/**
 * @copyright Copyright (c) 2016-present, TagSpaces GmbH.
 * @license AGPL-3.0
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU Affero General Public License, version 3,
 * as published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU Affero General Public License for more details.
 *
 * You should have received a copy of the GNU Affero General Public License, version 3,
 * along with this program.  If not, see <http://www.gnu.org/licenses/>
 *
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import en from '../_locales/en/messages.json' with { type: 'json' };
import type { MenuClick } from '../src/background/menu';
import images from './images.json' with { type: 'json' };
import { expect, openBrowser, test } from './fixture';
import {
  badge,
  clickMenu,
  frameIdOf,
  leftBehind,
  openPopup,
  openRealPopup,
  restart,
  savedFiles,
  sourceOf,
  withoutPopup,
} from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const TITLE = 'How to keep web pages';
const PNG = Buffer.from(images['/images/shelf.png'], 'base64');
const WEBP = Buffer.from('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA', 'base64');
const WAITING = en.appLauncher.message;
const ITEMS = [
  'selection-html',
  'selection-markdown',
  'page-html',
  'page-markdown',
  'page-complete',
  'page-screenshot',
  'page-full-screenshot',
  'page-bookmark',
  'image-save',
  'link-bookmark',
  'edit',
];

/** Chooses an item and returns the file it saved, which the button has confirmed. */
async function saveWith(
  worker: Worker,
  page: Page,
  item: string,
  info?: Omit<MenuClick, 'menuItemId'>,
) {
  await page.bringToFront();
  const before = (await savedFiles(worker)).length;
  await clickMenu(worker, page, item, info);
  await expect.poll(() => badge(worker), { timeout: 15_000 }).toEqual({ text: '✓', title: WAITING });
  const files = await savedFiles(worker);
  expect(files).toHaveLength(before + 1);
  return { name: files.at(-1)!.name, content: files.at(-1)!.content, text: files.at(-1)!.content.toString() };
}

/** Chooses an item that cannot save anything, and waits for the reason. */
async function failWith(
  worker: Worker,
  page: Page,
  item: string,
  reason: keyof typeof en,
  info?: Omit<MenuClick, 'menuItemId'>,
) {
  const before = (await savedFiles(worker)).length;
  await clickMenu(worker, page, item, info);
  await expect.poll(() => badge(worker)).toEqual({ text: '!', title: en[reason].message });
  expect(await savedFiles(worker)).toHaveLength(before);
}

const setting = (worker: Worker, values: object) =>
  worker.evaluate((changes) => chrome.storage.sync.set(changes), values);

/** The items that the browser has. It refuses to change one that is not there. */
const itemsIn = (part: Pick<Worker, 'evaluate'>) =>
  part.evaluate(async (ids) => {
    const there: string[] = [];
    for (const id of ids)
      await chrome.contextMenus.update(id, {}).then(
        () => there.push(id),
        () => {},
      );
    return there;
  }, ITEMS);

test.describe('a page', () => {
  for (const [item, name, parts] of [
    ['page-html', `${TITLE}.html`, ['<h2>Choosing a format</h2>', 'data-screenshot="data:image/jpeg']],
    ['page-markdown', `${TITLE}.md`, ['---\nurl: "', '## Choosing a format', '](data:image/png;base64,']],
    ['page-complete', `${TITLE}.mhtml`, ['Snapshot-Content-Location: ', 'Content-Type: image/png']],
    ['page-bookmark', `${TITLE}.html`, ['<h1 dir="auto"><a href="http', 'data-screenshot="data:image/jpeg']],
  ] as const)
    test(`is saved with ${item}`, async ({ context, worker, site }) => {
      const page = await context.newPage();
      await page.goto(site.url('article.html'));
      const file = await saveWith(worker, page, item);
      expect(file.name).toBe(name);
      expect(file.text).toContain(page.url());
      for (const part of parts) expect(file.text).toContain(part);
      await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
      // The check mark goes by itself.
      await expect.poll(() => badge(worker)).toEqual({ text: '', title: WAITING });
    });

  for (const [item, height] of [['page-screenshot', 720], ['page-full-screenshot', 2400]] as const)
    test(`is saved with ${item}`, async ({ context, worker, site }) => {
      const page = await context.newPage();
      await page.goto(site.url('tall.html'));
      const { name, content } = await saveWith(worker, page, item);
      expect(name).toMatch(/^Tall page \[screenshot 127\.0\.0\.1 \d{8}\]\.png$/);
      // Width and height in a PNG file
      expect([content.readUInt32BE(16), content.readUInt32BE(20)]).toEqual([1280, height]);
    });

  test('is saved as a whole also from a frame in it, and without what is selected', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await page.evaluate(() => {
      const frame = document.createElement('iframe');
      frame.src = '/frames/selection.html';
      document.body.append(frame);
      getSelection()!.selectAllChildren(document.querySelector('h2')!);
      return new Promise((resolve) => (frame.onload = resolve));
    });
    const { tabId } = await sourceOf(worker, page);
    const frameId = await frameIdOf(worker, tabId, '/frames/');
    const file = await saveWith(worker, page, 'page-markdown', { frameId });
    expect(file.name).toBe(`${TITLE}.md`);
    expect(file.text).toContain('Pages on the web change');
    expect(file.text).not.toContain('The picked part');
  });

  test('that is protected shows why', async ({ context, worker }) => {
    const page = await context.newPage();
    await page.goto('chrome://version');
    await failWith(worker, page, 'page-html', 'errorRestrictedPage');
    // Until the clipper is opened
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toBeVisible();
    await expect.poll(() => badge(worker)).toEqual({ text: '', title: WAITING });
  });

  for (const [kind, html] of [
    ['a frame', '<title>Mail</title><iframe srcdoc="<p>All of the text</p>"></iframe>'],
    [
      'a shadow tree',
      '<title>App</title><my-app><template shadowrootmode="open"><p>All of the text</p></template></my-app>',
    ],
  ] as const)
    test(`with all of its text in ${kind} is not saved, but shows why`, async ({ context, worker, site }) => {
      await context.route('**/unreadable.html', (route) =>
        route.fulfill({ contentType: 'text/html', body: html }),
      );
      const page = await context.newPage();
      await page.goto(site.url('unreadable.html'));
      await failWith(worker, page, 'page-html', 'noContentExtracted');
      await failWith(worker, page, 'page-markdown', 'noContentExtracted');
      await expect.poll(async () => (await leftBehind(worker)).hiddenPages).toBe(0);
      // Its other items need no text.
      await saveWith(worker, page, 'page-complete');
    });

  test('with only a picture is saved', async ({ context, worker, site }) => {
    await context.route('**/picture.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>One</title><img id="pick" src="/images/shelf.png">' }),
    );
    const page = await context.newPage();
    await page.goto(site.url('picture.html'));
    await page.evaluate(() => getSelection()!.selectAllChildren(document.body));
    for (const item of ['page-html', 'page-markdown', 'selection-html', 'selection-markdown'])
      expect((await saveWith(worker, page, item)).text).toContain('data:image/png;base64,');
  });

  test('that is closed right after the click shows why', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const { tabId, windowId } = await sourceOf(worker, page);
    const tab = { id: tabId, windowId, url: page.url() };
    await page.close();
    await worker.evaluate((clicked) => {
      const { onClicked } = chrome.contextMenus as unknown as {
        onClicked: { dispatch(info: object, tab: object): void };
      };
      onClicked.dispatch({ menuItemId: 'page-html', frameId: 0 }, clicked);
    }, tab);
    await expect.poll(() => badge(worker)).toEqual({ text: '!', title: en.errorTabChanged.message });
  });
});

test.describe('a selection', () => {
  test('is saved as HTML', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('selection.html'));
    await page.evaluate(() => getSelection()!.selectAllChildren(document.getElementById('pick')!));
    const file = await saveWith(worker, page, 'selection-html');
    expect(file.name).toBe('Pick a part.html');
    expect(file.text).toContain('<h2>The picked part</h2>');
    expect(file.text).not.toContain('not selected');
  });

  test('in a frame of another site is saved with the addresses of that frame', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('plain.html'));
    const elsewhere = site.url('elsewhere/selection.html').replace('127.0.0.1', 'localhost');
    await page.evaluate((src) => {
      document.body.innerHTML = `<p>Around</p><iframe src="${src}"></iframe>`;
    }, elsewhere);
    const frame = await (await page.waitForSelector('iframe')).contentFrame();
    await frame!.waitForSelector('#pick');
    await frame!.evaluate(() => {
      const pick = document.getElementById('pick')!;
      pick.querySelector('a')!.setAttribute('href', 'linked');
      getSelection()!.selectAllChildren(pick);
    });
    const { tabId } = await sourceOf(worker, page);
    const frameId = await frameIdOf(worker, tabId, 'localhost');
    const { name, text } = await saveWith(worker, page, 'selection-markdown', { frameId });
    expect(name).toBe('Useful links.md');
    expect(text).toContain(`url: "${page.url()}"`);
    expect(text).toContain('## The picked part');
    expect(text).toContain(`[this link](${new URL('linked', elsewhere)})`);
    expect(text).not.toContain('Around');
  });

  for (const [kind, html] of [
    ['srcdoc', '<iframe srcdoc="<p>Of the frame</p>"></iframe>'],
    ['sandboxed srcdoc', '<iframe sandbox srcdoc="<p>Of the frame</p>"></iframe>'],
    ['blank', '<iframe></iframe>'],
  ] as const)
    test(`in a ${kind} frame is saved, as are its links and images`, async ({ context, worker, site }) => {
      const page = await context.newPage();
      await page.goto(site.url('plain.html'));
      await page.evaluate((frame) => {
        document.body.innerHTML = `<p>Around</p>${frame}`;
      }, html);
      const frame = await (await page.waitForSelector('iframe')).contentFrame();
      const make = () => {
        document.body.innerHTML = '<p id="pick">Picked <a href="linked">this <b>link</b></a></p>';
        getSelection()!.selectAllChildren(document.getElementById('pick')!);
        const image = new Blob(['<svg xmlns="http://www.w3.org/2000/svg"/>'], { type: 'image/svg+xml' });
        return URL.createObjectURL(image);
      };
      await frame!.waitForLoadState();
      const srcUrl = await frame!.evaluate(make);
      const { tabId } = await sourceOf(worker, page);
      const frameId = await frameIdOf(worker, tabId, 'about:');
      const linkUrl = site.url('linked');
      const selection = await saveWith(worker, page, 'selection-markdown', { frameId });
      expect(selection.text).toContain(`Picked [this **link**](${linkUrl})`);
      expect(selection.text).not.toContain('Around');
      expect((await saveWith(worker, page, 'link-bookmark', { frameId, linkUrl })).name).toBe('this link.html');
      expect((await saveWith(worker, page, 'image-save', { frameId, srcUrl })).name).toBe('Useful links.svg');
    });

  test('is saved from a page that never finishes loading', async ({ context, worker, site }) => {
    const page = await context.newPage();
    // The parser waits for a script that never comes.
    await context.route('**/slow.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Slow</title><p id="pick">Here</p><script src="/never.js"></script><p>Not yet</p>' }),
    );
    await context.route('**/never.js', () => {});
    await page.goto(site.url('slow.html'), { waitUntil: 'commit' });
    await page.waitForSelector('#pick');
    await page.evaluate(() => getSelection()!.selectAllChildren(document.getElementById('pick')!));
    expect(await page.evaluate(() => document.readyState)).toBe('loading');
    const { name, text } = await saveWith(worker, page, 'selection-markdown');
    expect(name).toBe('Slow.md');
    expect(text).toMatch(/\nHere\s*$/);
  });

  test('or an image on a protected page shows why', async ({ context, worker }) => {
    const page = await context.newPage();
    await page.goto('chrome://version');
    await failWith(worker, page, 'selection-html', 'errorRestrictedPage');
    await failWith(worker, page, 'image-save', 'errorImageFailed', { srcUrl: 'chrome://theme/IDR_PRODUCT_LOGO' });
  });

  test('in a text field is saved, and never the page in its place', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('plain.html'));
    await page.evaluate(() => {
      document.body.innerHTML = '<p>Around</p><textarea>One two three</textarea>';
      const field = document.querySelector('textarea')!;
      field.focus();
      field.setSelectionRange(4, 7);
    });
    const { text } = await saveWith(worker, page, 'selection-markdown');
    expect(text.split('---\n').at(-1)!.trim()).toBe('two');
    await page.evaluate(() => document.querySelector('textarea')!.setSelectionRange(0, 0));
    await failWith(worker, page, 'selection-markdown', 'errorConvertFailed');
  });
});

test.describe('an image', () => {
  let origin = '';
  let server: ReturnType<typeof createServer>;

  test.beforeAll(async () => {
    const answer = (response: ServerResponse, type: string | undefined, content: string | Buffer) =>
      response.writeHead(200, type ? { 'Content-Type': type } : {}).end(content);
    server = createServer((request, response) => {
      const loggedIn = request.headers.cookie?.includes('session=1');
      switch (request.url!.split('?')[0]) {
        case '/page.html':
          // As strict as pages can be: this must not stop the extension.
          response.setHeader('Content-Security-Policy', "connect-src 'none'; img-src * data: blob:");
          response.setHeader('Set-Cookie', 'session=1; HttpOnly; SameSite=Strict');
          return answer(response, 'text/html; charset=utf-8', '<title>Pictures</title><p>Text</p>');
        case '/photo.png':
          return answer(response, 'image/webp', WEBP);
        case '/raw.bin':
          return answer(response, 'application/octet-stream', PNG);
        case '/photo.v2.png':
          return answer(response, 'text/html', PNG);
        case '/untyped':
          return answer(response, undefined, PNG);
        case '/private/M%C3%BCnchen%20%E7%8C%AB.png':
          return loggedIn
            ? answer(response, 'image/png', PNG)
            : response.writeHead(302, { Location: '/login' }).end();
        case '/slow.png': {
          // Only for the extension: a second for each piece, longer than 30 in all.
          if (request.headers['sec-fetch-dest'] === 'image') return answer(response, 'image/png', PNG);
          response.writeHead(200, { 'Content-Type': 'image/png' }).write(PNG);
          let pieces = 0;
          const timer = setInterval(() => {
            if (++pieces > 33) response.end();
            else response.write(Buffer.alloc(3));
          }, 1000);
          return response.on('close', () => clearInterval(timer));
        }
        case '/login':
          return answer(response, 'text/html', '<title>Log in</title>');
        default:
          return response.writeHead(404, { 'Content-Type': 'image/png' }).end(PNG);
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  test.afterAll(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  async function open(context: BrowserContext, address = `${origin}/page.html`) {
    const page = await context.newPage();
    await page.goto(address);
    return page;
  }

  for (const [what, address, name, content] of [
    ['under the extension of what it is', '/photo.png?w=1', 'photo.webp', WEBP],
    ['that needs a login', '/private/M%C3%BCnchen%20%E7%8C%AB.png', 'München 猫.png', PNG],
    ['whose type the server does not know', '/raw.bin', 'raw.bin.png', PNG],
    ['without a type', '/untyped', 'untyped.png', PNG],
    ['that is said to be a web page', '/photo.v2.png', 'photo.v2.png', PNG],
  ] as const)
    test(`is saved ${what}`, async ({ context, worker }) => {
      const page = await open(context);
      const file = await saveWith(worker, page, 'image-save', { srcUrl: origin + address });
      expect(file.name).toBe(name);
      expect(file.content.equals(content)).toBe(true);
      await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
    });

  test('is not saved if something else comes in its place', async ({ context, worker }) => {
    const page = await open(context);
    const missing = `${origin}/private/M%C3%BCnchen%20%E7%8C%AB.png`;
    await context.clearCookies();
    await failWith(worker, page, 'image-save', 'errorImageFailed', { srcUrl: missing });
    await failWith(worker, page, 'image-save', 'errorImageFailed', { srcUrl: `${origin}/gone.png` });
    await failWith(worker, page, 'image-save', 'errorImageFailed', { srcUrl: 'http://127.0.0.1:1/a.png' });
    // A browser may leave out an address that is very long.
    await failWith(worker, page, 'image-save', 'errorImageFailed');
    await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
  });

  test('that comes slowly is part of the page all the same', async ({ context, worker }) => {
    test.slow();
    const page = await open(context);
    await page.evaluate(() => {
      document.body.innerHTML = `<p>Text</p>${'<img src="/photo.png">'.repeat(9)}<img src="/slow.png">`;
    });
    await clickMenu(worker, page, 'page-html');
    await expect.poll(async () => (await savedFiles(worker)).length, { timeout: 60_000 }).toBe(1);
    const html = (await savedFiles(worker))[0]!.content.toString();
    expect(html.match(/<img src="data:image\/webp/g)).toHaveLength(9);
    expect(html).toContain(`<img src="data:image/png;base64,${PNG.toString('base64')}`);
  });

  test('that is in its own address is saved, however long that is', async ({ context, worker }) => {
    const page = await open(context);
    const large = Buffer.concat([PNG, Buffer.alloc(9_000_000, 7)]);
    const srcUrl = `data:image/png;base64,${large.toString('base64')}`;
    const file = await saveWith(worker, page, 'image-save', { srcUrl });
    expect(file.name).toBe('Pictures.png');
    expect(file.content.equals(large)).toBe(true);
    const svg = await saveWith(worker, page, 'image-save', {
      srcUrl: 'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg"/%3E',
    });
    expect([svg.name, svg.text]).toEqual(['Pictures.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>']);
  });

  test('that a script has made is saved from the frame it is in', async ({ context, worker, site }) => {
    const page = await open(context, site.url('plain.html'));
    const elsewhere = `${origin}/page.html`.replace('127.0.0.1', 'localhost');
    await page.evaluate((src) => {
      document.body.innerHTML = `<iframe src="${src}"></iframe>`;
    }, elsewhere);
    const frame = await (await page.waitForSelector('iframe')).contentFrame();
    await frame!.waitForSelector('p');
    const make = () =>
      frame!.evaluate((base64) => {
        const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
        return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
      }, PNG.toString('base64'));
    const { tabId } = await sourceOf(worker, page);
    const frameId = await frameIdOf(worker, tabId, 'localhost');
    const srcUrl = await make();
    const file = await saveWith(worker, page, 'image-save', { srcUrl, frameId });
    // The page's title, as its address says nothing.
    expect(file.name).toBe('Useful links.png');
    expect(file.content.equals(PNG)).toBe(true);
    // Many pages give the address up once the image is shown.
    await frame!.evaluate((address) => URL.revokeObjectURL(address), srcUrl);
    await failWith(worker, page, 'image-save', 'errorImageFailed', { srcUrl, frameId });
  });

  test('on disk is saved', async ({ context, worker }) => {
    const folder = await mkdtemp(path.join(tmpdir(), 'web-clipper-'));
    await writeFile(path.join(folder, 'page.html'), '<title>Local</title><img src="A%20shelf.png">');
    await writeFile(path.join(folder, 'A shelf.png'), PNG);
    const page = await open(context, pathToFileURL(path.join(folder, 'page.html')).href);
    const srcUrl = await page.evaluate(() => document.querySelector('img')!.src);
    const file = await saveWith(worker, page, 'image-save', { srcUrl });
    expect(file.name).toBe('A shelf.png');
    expect(file.content.equals(PNG)).toBe(true);
    await rm(folder, { recursive: true });
  });
});

test.describe('a link', () => {
  test('is saved as a bookmark named after its text, without a picture', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await setting(worker, { enableAutoTagging: true });
    const linkUrl = 'https://example.com/markdown';
    const file = await saveWith(worker, page, 'link-bookmark', { linkUrl });
    expect(file.name).toBe('Markdown.html');
    expect(file.text).toContain(`<h1 dir="auto"><a href="${linkUrl}">Markdown</a></h1>`);
    expect(file.text).not.toContain('data:image');
  });

  test('in a frame of another site has the text that is on screen there', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('plain.html'));
    const elsewhere = site.url('elsewhere/plain.html').replace('127.0.0.1', 'localhost');
    const linkUrl = 'https://example.com/a?b=1&c=%C3%BC';
    await page.evaluate(
      ([src, href]) => {
        document.body.innerHTML = `<a href="${href}">Not this one</a><iframe src="${src}"></iframe>`;
      },
      [elsewhere, linkUrl] as const,
    );
    const frame = await (await page.waitForSelector('iframe')).contentFrame();
    await frame!.waitForSelector('a');
    await frame!.evaluate((href) => {
      document.body.innerHTML = `
        <a href="${href}"><img alt="Picture"></a>
        <a href="${href}"><h3>First &lt;line&gt; 👩‍👧</h3><p>second <span hidden>hidden</span>line</p></a>
        <a href="${href}">Third</a>`;
    }, linkUrl);
    const { tabId } = await sourceOf(worker, page);
    const frameId = await frameIdOf(worker, tabId, 'localhost');
    const file = await saveWith(worker, page, 'link-bookmark', { linkUrl, frameId });
    expect(file.name).toBe('First -line- 👩👧 second line.html');
    expect(file.text).toContain(`<a href="${linkUrl.replace('&', '&amp;')}">First &lt;line&gt; 👩‍👧 second line</a>`);
    expect(file.text).not.toContain('data:image');
  });

  test('to a local file is not saved from a website', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('plain.html'));
    const linkUrl = 'file://evil.example/share/x.exe';
    await failWith(worker, page, 'link-bookmark', 'errorLocalLink', { linkUrl });
  });

  test('without any text is named after its address', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('plain.html'));
    const linkUrl = 'https://example.com/shelf/one.html';
    const file = await saveWith(worker, page, 'link-bookmark', { linkUrl });
    expect(file.name).toBe('example.com-shelf-one.html');
  });
});

/** What is different each time: the moment of saving. */
const timeless = (text: string) =>
  text.replace(/data-scrappedon="[^"]+"|^date: ".+"$/gm, '');

for (const [name, settings] of [
  ['default settings', {}],
  ['every setting changed', {
    enableAutoTagging: true,
    enableFrontMatter: false,
    enableImageDataUrl: false,
    enableScreenshotEmbedding: false,
    screenshotFormat: 'jpeg',
    screenshotQuality: 50,
    downloadSubfolder: 'Clips/Web',
  }],
] as const)
  test(`menu and popup produce the same file (${name})`, async ({ context, worker, site }) => {
    test.slow();
    await setting(worker, settings);
    for (const address of ['article.html', 'plain.html'])
      for (const [button, item] of [
        ['#saveWholePageAsHtml', 'page-html'],
        ['#markdownPreview, #saveWholePageAsHtml', 'page-markdown'],
        ['#saveAsBookmark', 'page-bookmark'],
        ['#saveScreenshot', 'page-screenshot'],
        ['#saveFullScreenshot', 'page-full-screenshot'],
      ] as const) {
        const page = await context.newPage();
        await page.goto(site.url(address));
        const popup = await openPopup(context, worker, page);
        await expect(popup.locator('#fullPreview')).toBeEnabled();
        for (const id of button.split(', ')) await popup.locator(id).click();
        await expect(popup.locator('#status')).toHaveText(/^Saved ./, { timeout: 15_000 });
        await popup.close();
        const fromPopup = (await savedFiles(worker)).at(-1)!;
        const fromMenu = await saveWith(worker, page, item);
        expect(fromMenu.name).toBe(fromPopup.name);
        // Not as text, which would fill the screen with pictures.
        expect(timeless(fromMenu.text) === timeless(fromPopup.content.toString()), `${address} ${item}`).toBe(true);
        await page.close();
      }
  });

test('every action asks where to save, inside the subfolder, if that is set', async ({
  context,
  worker,
  site,
}) => {
  test.slow();
  await setting(worker, { alwaysAskWhereToSave: true, downloadSubfolder: 'Clips/Web' });
  /** Every file since the last time. */
  let seen = 0;
  const expectAsked = async (count: number) => {
    await expect
      .poll(async () => (await savedFiles(worker)).length, { timeout: 15_000 })
      .toBe(seen + count);
    for (const { name, saveAs } of (await savedFiles(worker)).slice(seen)) {
      expect(saveAs, name).toBe(true);
      expect(name).toMatch(/^Clips\/Web\/[^/]+$/);
    }
    seen += count;
  };
  const page = await context.newPage();
  await page.goto(site.url('article.html'));

  // The popup, with a picture opened on its own for the last button
  const BUTTONS = [
    '#saveWholePageAsHtml',
    '#saveAsMhtml',
    '#saveScreenshot',
    '#saveFullScreenshot',
    '#saveAsBookmark',
  ];
  const press = async (clipper: Page) => {
    for (const button of BUTTONS) {
      await clipper.locator(button).click();
      await expectAsked(1);
      await expect(clipper.locator(button)).toHaveAttribute('aria-disabled', 'false');
    }
  };
  const popup = await openPopup(context, worker, page);
  await press(popup);
  await popup.close();
  const picture = await context.newPage();
  await picture.goto(site.url('images/shelf.png'));
  const other = await openPopup(context, worker, picture);
  await other.locator('#downloadFile').click();
  await expectAsked(1);
  await other.close();

  // The menu
  await page.evaluate(() => getSelection()!.selectAllChildren(document.querySelector('p')!));
  const link = { linkUrl: site.url('tall.html') };
  const image = { srcUrl: site.url('images/shelf.png') };
  const items = ITEMS.filter((id) => id !== 'edit');
  for (const item of items) await saveWith(worker, page, item, { ...link, ...image });
  await expectAsked(items.length);

  // The window
  await page.bringToFront();
  const opened = context.waitForEvent('page', (each) => each.url().includes('/clipper.html'));
  await withoutPopup(worker);
  await clickMenu(worker, page, 'edit');
  await press(await opened);
});

test('two saves at once do not mix', async ({ context, worker, site }) => {
  const pages: Page[] = [];
  for (const [address, word] of [['one.html', 'apple'], ['two.html', 'pear']] as const) {
    await context.route(`**/${address}`, (route) =>
      route.fulfill({ contentType: 'text/html', body: `<title>${word}</title><p>${word} `.repeat(200) }),
    );
    const page = await context.newPage();
    await page.goto(site.url(address));
    pages.push(page);
  }
  await Promise.all(pages.map((page) => clickMenu(worker, page, 'page-html')));
  await expect.poll(async () => (await savedFiles(worker)).length).toBe(2);
  const files = await savedFiles(worker);
  expect(files.map(({ name }) => name).sort()).toEqual(['apple.html', 'pear.html']);
  for (const { name, content } of files) {
    const [own, other] = name === 'apple.html' ? ['apple', 'pear'] : ['pear', 'apple'];
    expect(content.toString()).toContain(own);
    expect(content.toString()).not.toContain(other);
  }
  await expect.poll(async () => (await badge(worker)).text).toBe('✓');
  await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
});

test('of two saves at once, the one that fails is not overlooked', async ({ context, worker, site }) => {
  const page = await context.newPage();
  await page.goto(site.url('tall.html'));
  const other = await context.newPage();
  await other.goto('chrome://version');
  await page.bringToFront();
  await Promise.all([
    clickMenu(worker, page, 'page-full-screenshot'),
    clickMenu(worker, other, 'page-html'),
  ]);
  expect((await badge(worker)).text).toBe('…');
  const failed = { text: '!', title: en.errorRestrictedPage.message };
  await expect.poll(() => badge(worker), { timeout: 15_000 }).toEqual(failed);
  expect(await savedFiles(worker)).toHaveLength(1);
  // Something saved after that makes it old news.
  await saveWith(worker, page, 'page-bookmark');
  await expect.poll(() => badge(worker)).toEqual({ text: '', title: WAITING });
});

test.describe('the popup', () => {
  const REASON = `${en.errorSaveFailed.message} (Disk full)`;
  const failOnce = (worker: Worker) =>
    worker.evaluate(() => {
      const download = chrome.downloads.download;
      chrome.downloads.download = (async () => {
        chrome.downloads.download = download;
        throw new Error('Disk full');
      }) as typeof download;
    });

  test('leaves its failure to the button if it is closed', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await failOnce(worker);
    const inPopup = await openRealPopup(context, worker, page);
    await expect.poll(() => inPopup(() => !!document.querySelector('#fullPreview:enabled'))).toBe(true);
    await inPopup(() => {
      document.getElementById('saveAsBookmark')!.click();
      window.close();
    });
    const failed = { text: '!', title: REASON };
    await expect.poll(() => badge(worker)).toEqual(failed);
    const kept = { lastError: { error: 'saveFailed', detail: 'Disk full' } };
    expect(await worker.evaluate(() => chrome.storage.session.get())).toEqual(kept);
  });

  test('shows it itself if it is open', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await failOnce(worker);
    const popup = await openPopup(context, worker, page);
    await popup.locator('#saveAsBookmark').click();
    await expect(popup.locator('#status')).toHaveText(REASON);
    await expect.poll(() => badge(worker)).toEqual({ text: '', title: WAITING });
  });
});

test.describe('the menu', () => {
  test('is there after installing, and follows the settings', async ({ worker }) => {
    await expect.poll(() => itemsIn(worker)).toEqual(ITEMS);
    const hidden = ['page-html', 'link-bookmark'];
    await setting(worker, { contextMenuHiddenItems: ['page-complete'] });
    await setting(worker, { contextMenuHiddenItems: hidden });
    await expect.poll(() => itemsIn(worker)).toEqual(ITEMS.filter((id) => !hidden.includes(id)));
    await setting(worker, { contextMenuHiddenItems: ITEMS });
    await expect.poll(() => itemsIn(worker)).toEqual([]);
    await setting(worker, { contextMenuHiddenItems: [] });
    await expect.poll(() => itemsIn(worker)).toEqual(ITEMS);
  });

  test('works after the background was stopped, which leaves no old sign', async ({
    context,
    worker,
    extensionPage,
    site,
  }) => {
    await expect.poll(() => itemsIn(worker)).toEqual(ITEMS);
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await worker.evaluate(() => {
      // A job that is under way when it happens
      chrome.downloads.download = () => new Promise(() => {});
    });
    await clickMenu(worker, page, 'page-bookmark');
    await expect.poll(async () => (await badge(worker)).text).toBe('…');

    const inBackground = await restart(context, extensionPage);
    // From here on, the page of the extension stands in for the background.
    await expect.poll(() => badge(extensionPage)).toEqual({ text: '', title: WAITING });
    expect(await itemsIn(extensionPage)).toEqual(ITEMS);
    await inBackground(async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const { onClicked } = chrome.contextMenus as unknown as {
        onClicked: { dispatch(info: object, tab?: object): void };
      };
      onClicked.dispatch({ menuItemId: 'page-bookmark', frameId: 0 }, tab);
    });
    await expect.poll(async () => (await badge(extensionPage)).text, { timeout: 15_000 }).toBe('✓');
    const saved = await extensionPage.evaluate(() => chrome.downloads.search({ state: 'complete' }));
    expect(saved).toHaveLength(1);
  });

  test('has the last error also after that', async ({ context, worker, extensionPage }) => {
    const page = await context.newPage();
    await page.goto('chrome://version');
    await failWith(worker, page, 'page-html', 'errorRestrictedPage');
    await restart(context, extensionPage);
    const failed = { text: '!', title: en.errorRestrictedPage.message };
    await expect.poll(() => badge(extensionPage)).toEqual(failed);
    await extensionPage.evaluate(() =>
      chrome.runtime.sendMessage({ target: 'background', type: 'clear-error' }),
    );
    await expect.poll(() => badge(extensionPage)).toEqual({ text: '', title: WAITING });
  });

  // Chrome drops it then, and tells the extension of neither.
  test('is there after the extension was turned off and on', async ({ context, worker, extensionPage }) => {
    await setting(worker, { contextMenuHiddenItems: ['selection-html', 'edit'] });
    const shown = ITEMS.filter((id) => id !== 'selection-html' && id !== 'edit');
    await expect.poll(() => itemsIn(worker)).toEqual(shown);
    const options = extensionPage.url();
    const page = await context.newPage();
    await page.goto('chrome://extensions');
    // As the switch there does
    await page.evaluate(async (id) => {
      const { management } = chrome as unknown as {
        management: { setEnabled(id: string, enabled: boolean): Promise<void> };
      };
      await management.setEnabled(id, false);
      await management.setEnabled(id, true);
    }, new URL(options).host);
    await page.goto(options);
    await expect.poll(() => itemsIn(page)).toEqual(shown);
  });

  test.describe('when the browser starts again', () => {
    test.use({
      // Playwright requires the braces.
      // eslint-disable-next-line no-empty-pattern
      profile: async ({}, use) => {
        const folder = await mkdtemp(path.join(tmpdir(), 'web-clipper-'));
        await use(folder);
        // Chrome may still be writing.
        await rm(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
      },
    });

    test('is there with each item once', async ({ context, worker, profile }) => {
      await setting(worker, { contextMenuHiddenItems: ['page-complete'] });
      const shown = ITEMS.filter((id) => id !== 'page-complete');
      await expect.poll(() => itemsIn(worker)).toEqual(shown);
      const options = new URL('/options.html', worker.url()).href;
      await context.close();
      const again = await openBrowser(profile);
      // Playwright often gets no answer from a background that started before it was there.
      const page = await again.newPage();
      await page.goto(options);
      await expect.poll(() => itemsIn(page)).toEqual(shown);
      await again.close();
    });
  });
});
