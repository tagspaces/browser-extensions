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

import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { browser } from 'wxt/browser';
import images from './images.json' with { type: 'json' };
import type { ClipRequest } from '../src/shared/types';
import { expect, test } from './fixture';
import { holdPage, leftBehind, savedFiles, sendJob, sourceOf } from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const TITLE = 'How to keep web pages';
const SHELF = `data:image/png;base64,${images['/images/shelf.png']}`;
const JPEG = 'data:image/jpeg;base64,/9j/';

test.describe('an article', () => {
  test('as HTML, with its images and a picture of it', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    const result = await sendJob(extensionPage, { action: 'html', source });
    expect(result).toEqual({ ok: true, fileName: `${TITLE}.html` });

    const files = await savedFiles(worker);
    expect(files.map(({ name, saveAs }) => ({ name, saveAs }))).toEqual([
      { name: `${TITLE}.html`, saveAs: undefined },
    ]);
    const saved = readable(files[0]!.content);
    expect(saved).toContain('<h2>Choosing a format</h2>');
    expect(saved).toContain(SHELF);
    expect(saved).toContain('data-createdwith="TagSpaces Web Clipper (Chrome)"');
    expect(saved).toContain(`data-sourceurl="${page.url()}"`);
    expect(saved).toContain(`data-screenshot="${JPEG}`);
    expect(saved).not.toContain('<script');
  });

  test('without a picture if another tab is on screen', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    await extensionPage.bringToFront();
    expect((await sendJob(extensionPage, { action: 'html', source })).ok).toBe(true);
    const [file] = await savedFiles(worker);
    expect(readable(file!.content)).not.toContain('data-screenshot');
  });

  test('as Markdown', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'markdown', source, tags: ['web', '猫'] });
    const [file] = await savedFiles(worker);
    expect(file!.name).toBe(`${TITLE} [web 猫].md`);
    const markdown = file!.content.toString();
    const [, frontMatter] = markdown.split('---\n');
    expect(frontMatter).toContain(`url: "${page.url()}"\ndate: "`);
    expect(frontMatter).toContain('tags:\n  - "web"\n  - "猫"\n');
    expect(markdown).toContain('## Choosing a format');
    expect(markdown).toContain(`![A shelf of saved pages](${SHELF})`);
  });

  test('as a bookmark', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'bookmark', source });
    const [file] = await savedFiles(worker);
    expect(file!.name).toBe(`${TITLE}.html`);
    const bookmark = readable(file!.content);
    expect(bookmark).toContain(`<h1 dir="auto"><a href="${page.url()}">${TITLE}</a></h1>`);
    expect(bookmark).toContain(`data-sourceurl="${page.url()}"`);
    expect(bookmark).toContain(`data-screenshot="${JPEG}`);
    expect(bookmark).toContain(`<img src="${JPEG}`);
  });

  test('complete', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    const result = await sendJob(extensionPage, { action: 'complete', source });
    expect(result).toEqual({ ok: true, fileName: `${TITLE}.mhtml` });
    const [file] = await savedFiles(worker);
    expect(file!.name).toBe(`${TITLE}.mhtml`);
    const mhtml = file!.content.toString();
    expect(mhtml).toContain(`Snapshot-Content-Location: ${page.url()}`);
    expect(mhtml).toContain(`Content-Location: ${new URL('/images/shelf.png', page.url())}`);
  });
});

test('a chart drawn as SVG is in the simplified page, with the text around it', async ({
  context,
  worker,
  extensionPage,
  site,
}) => {
  const page = await context.newPage();
  await page.goto(site.url('chart.html'));
  const source = await sourceOf(worker, page);
  for (const action of ['html', 'markdown'] as const)
    await sendJob(extensionPage, { action, content: 'simplified', source });
  const [html, markdown] = (await savedFiles(worker)).map(({ content }) => content.toString());

  await page.setContent(html!);
  const chart = page.locator('svg');
  await expect(chart).toHaveCount(1);
  expect((await chart.boundingBox())!.width).toBeGreaterThan(300);
  const text = await page.locator('body').innerText();
  const parts = ['has grown in every year', '2024 📚', 'If this goes on', 'How the books were counted'];
  const places = parts.map((part) => text.indexOf(part));
  expect(places).not.toContain(-1);
  expect(places).toEqual([...places].sort((a, b) => a - b));
  expect(text).not.toMatch(/Hidden data|Download/);

  const [, address] = /\n\n!\[Books by year\]\((data:image\/svg\+xml;base64,[^)]+)\)\n\n/.exec(markdown!)!;
  const size = await page.evaluate(async (src) => {
    const image = new Image();
    image.src = src!;
    await image.decode();
    return [image.naturalWidth, image.naturalHeight];
  }, address);
  expect(size).toEqual([640, 400]);
});

test('a selection in a frame is saved with its own links', async ({ context, worker, extensionPage, site }) => {
  const page = await context.newPage();
  await page.goto(site.url('plain.html'));
  // In a folder of its own, so that its relative addresses differ from the page's
  await page.evaluate(() => {
    document.body.innerHTML = '<p>Around</p><iframe src="/frames/selection.html"></iframe>';
  });
  const frame = await (await page.waitForSelector('iframe')).contentFrame();
  await frame!.waitForSelector('#pick');
  await frame!.evaluate(() => {
    const pick = document.getElementById('pick')!;
    pick.querySelector('a')!.setAttribute('href', 'linked');
    getSelection()!.selectAllChildren(pick);
  });
  const source = await sourceOf(worker, page);
  const frameId = await worker.evaluate(async (tabId) => {
    const target = { tabId, allFrames: true };
    const results = await chrome.scripting.executeScript({ target, func: () => 0 });
    return results.find((each) => each.frameId !== 0)!.frameId;
  }, source.tabId);

  await sendJob(extensionPage, { action: 'markdown', source: { ...source, frameId } });
  const [file] = await savedFiles(worker);
  expect(file!.name).toBe('Useful links.md');
  const markdown = file!.content.toString();
  expect(markdown).toContain(`url: "${page.url()}"`);
  expect(markdown).toContain('## The picked part');
  expect(markdown).toContain(`[this link](${new URL('/frames/linked', page.url())})`);
  expect(markdown).not.toContain('not selected');
  expect(markdown).not.toContain('Around');
});

test('a selection is read without the page loading anything again', async ({ context, worker, extensionPage, site }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ enableImageDataUrl: false }));
  const loaded: string[] = [];
  await context.route('**/selected/*', (route) => {
    loaded.push(path.basename(route.request().url()));
    const headers = { 'Cache-Control': 'no-store', 'Content-Type': 'image/png' };
    return route.fulfill({ headers, body: Buffer.from(images['/images/shelf.png'], 'base64') });
  });
  const page = await context.newPage();
  await page.goto(site.url('selection.html'));
  await page.evaluate(() => {
    document.getElementById('pick')!.innerHTML = `
      <p>First</p><img src="/selected/image"><video src="/selected/video" poster="/selected/poster"></video>
      <audio src="/selected/audio"></audio><p>Last <b>words</b></p>`;
  });
  await expect.poll(() => new Set(loaded).size).toBeGreaterThanOrEqual(3);
  await page.waitForTimeout(500);
  loaded.length = 0;
  await page.evaluate(() => {
    const [first, last] = document.querySelectorAll('#pick p');
    getSelection()!.setBaseAndExtent(first!.firstChild!, 2, last!.querySelector('b')!.firstChild!, 4);
  });
  const source = await sourceOf(worker, page);
  await sendJob(extensionPage, { action: 'html', content: 'selection', source });
  const [file] = await savedFiles(worker);
  const saved = readable(file!.content);
  expect(saved).toContain('<p>rst</p><img ');
  expect(saved).toContain('<p>Last <b>word</b></p>');
  expect(saved).toContain(`<video src="${site.url('selected/video')}"`);
  await page.waitForTimeout(500);
  expect(loaded).toEqual([]);
});

test('a map page has its place in the name', async ({ context, worker, extensionPage, site }) => {
  const body = await site.html('map.html');
  await context.route('https://www.openstreetmap.org/', (route) =>
    route.fulfill({ contentType: 'text/html', body }),
  );
  const page = await context.newPage();
  await page.goto('https://www.openstreetmap.org/#map=15/48.1401285/11.5732137');
  const source = await sourceOf(worker, page);
  await sendJob(extensionPage, { action: 'html', source });
  expect((await savedFiles(worker)).map(({ name }) => name)).toEqual([
    'Map of Munich [8FWH4HRF+37].html',
  ]);
});

test('saves a page whose title Chrome would reject', async ({ context, worker, extensionPage, site }) => {
  const page = await context.newPage();
  await page.goto(site.url('plain.html'));
  await page.evaluate(() => {
    document.title = '..Emoji 👨‍👩 \n name';
  });
  const source = await sourceOf(worker, page);
  const fileName = 'Emoji 👨👩 name.html';
  expect(await sendJob(extensionPage, { action: 'html', source })).toEqual({ ok: true, fileName });
  const files = await savedFiles(worker);
  expect(files.map(({ name }) => name)).toEqual([fileName]);
  expect(readable(files[0]!.content)).toContain('<h1>Links</h1>');
});

// Firefox refuses such names. They are the same in every browser.
test('special spaces in title and tags become ordinary ones', async ({
  context,
  worker,
  extensionPage,
  site,
}) => {
  const page = await context.newPage();
  await page.goto(site.url('plain.html'));
  await page.evaluate(() => {
    document.title = 'Prix\u00a0: 6\u202f€';
  });
  const source = await sourceOf(worker, page);
  await sendJob(extensionPage, { action: 'html', source });
  await sendJob(extensionPage, {
    action: 'markdown',
    source,
    title: 'Mine\u2009too',
    tags: ['a\u00a0b'],
  });
  const names = (await savedFiles(worker)).map(({ name }) => name);
  expect(names).toEqual(['Prix - 6 €.html', 'Mine too [a b].md']);
});

test('a protected page gives a reason', async ({ context, worker, extensionPage }) => {
  const page = await context.newPage();
  await page.goto('chrome://version');
  const source = await sourceOf(worker, page);
  for (const action of ['html', 'complete'] as const) {
    const result = await sendJob(extensionPage, { action, source });
    expect(result).toEqual({ ok: false, error: 'restrictedPage' });
  }
  expect(await savedFiles(worker)).toEqual([]);
  // A bookmark needs nothing from the page.
  expect((await sendJob(extensionPage, { action: 'bookmark', source })).ok).toBe(true);
});

test("the browser's PDF viewer gives a reason", async ({ context, worker, extensionPage, site }) => {
  await context.route('**/paper.pdf', (route) =>
    route.fulfill({ contentType: 'application/pdf', body: '%PDF-1.4\ntrailer<</Root 1 0 R>>' }),
  );
  const page = await context.newPage();
  await page.goto(site.url('paper.pdf'));
  const source = await sourceOf(worker, page);
  const jobs: Partial<ClipRequest>[] = [{}, { action: 'complete' }];
  // Also under a name the user has chosen
  jobs.push({ action: 'complete', title: 'Paper', tags: [] });
  for (const job of jobs) {
    const result = await sendJob(extensionPage, { action: 'html', source, ...job });
    expect(result).toEqual({ ok: false, error: 'restrictedPage' });
  }
  expect(await savedFiles(worker)).toEqual([]);
});

for (const [kind, first, next] of [
  ['page', 'article.html', 'plain.html'],
  ['route after #', 'article.html#inbox/One', 'article.html#inbox/Two'],
] as const)
  test(`a complete page is not saved under the name of the ${kind} before`, async ({
    context,
    worker,
    extensionPage,
    site,
  }) => {
    const page = await context.newPage();
    await page.goto(site.url(first));
    const source = await sourceOf(worker, page);
    const id = await holdPage(extensionPage, {
      html: await page.content(),
      url: page.url(),
      title: TITLE,
    });
    await page.goto(site.url(next));
    const captured = { id, kind: 'page' } as const;
    const result = await sendJob(extensionPage, { action: 'complete', source, captured });
    expect(result).toEqual({ ok: false, error: 'tabChanged' });
    expect(await savedFiles(worker)).toEqual([]);
  });

test('two pages at once are kept apart, and nothing is left behind', async ({
  context,
  worker,
  extensionPage,
  site,
}) => {
  const pages = [
    { file: 'article.html', name: `${TITLE}.html`, heading: '<h2>Choosing a format</h2>' },
    { file: 'plain.html', name: 'Useful links.html', heading: '<h1>Links</h1>' },
  ];
  const sources = [];
  for (const { file } of pages) {
    const page = await context.newPage();
    await page.goto(site.url(file));
    sources.push(await sourceOf(worker, page));
  }
  const opened = await worker.evaluateHandle(() => {
    const addresses: string[] = [];
    const open = chrome.offscreen.createDocument.bind(chrome.offscreen);
    chrome.offscreen.createDocument = ((options: { url: string }) => {
      addresses.push(options.url);
      return open(options as never);
    }) as typeof open;
    return addresses;
  });
  // They share the hidden page.
  const results = await Promise.all(
    sources.map((source) => sendJob(extensionPage, { action: 'html', source })),
  );
  expect(results).toEqual(pages.map(({ name }) => ({ ok: true, fileName: name })));
  const files = await savedFiles(worker);
  expect(files).toHaveLength(2);
  for (const { file, name, heading } of pages) {
    const saved = readable(files.find((each) => each.name === name)!.content);
    expect(saved).toContain(heading);
    expect(saved).toContain(`data-sourceurl="${site.url(file)}"`);
    for (const other of pages) if (other.file !== file) expect(saved).not.toContain(other.heading);
  }
  expect(await opened.jsonValue()).toContain('offscreen.html');
  await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
});

test.describe('without Playwright renaming the files', () => {
  test.use({
    // Playwright requires the braces.
    // eslint-disable-next-line no-empty-pattern
    profile: async ({}, use) => {
      const folder = await mkdtemp(path.join(tmpdir(), 'web-clipper-'));
      const preferences = { download: { default_directory: path.join(folder, 'downloads') } };
      await mkdir(path.join(folder, 'Default'));
      await writeFile(path.join(folder, 'Default/Preferences'), JSON.stringify(preferences));
      await use(folder);
      // Chrome may still be writing.
      await rm(folder, { recursive: true, maxRetries: 5, retryDelay: 100 });
    },
  });

  test('the .html, .md and .mhtml extensions survive', async ({ context, profile, worker, extensionPage, site }) => {
    const page = await context.newPage();
    // Nothing may end up in the real Downloads folder.
    const folder = path.join(profile, 'downloads');
    await page.goto('chrome://settings/downloads');
    await expect(page.locator('#defaultDownloadPath')).toHaveText(folder);

    const session = await context.newCDPSession(page);
    await session.send('Browser.setDownloadBehavior', { behavior: 'default' });
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    const actions = ['complete', 'html', 'markdown'] as const;
    for (const action of actions)
      expect((await sendJob(extensionPage, { action, source })).ok).toBe(true);
    // Under a title of its own, as a page and its bookmark both end in .html
    const named = { source, title: 'Bookmark', tags: [] };
    expect((await sendJob(extensionPage, { action: 'bookmark', ...named })).ok).toBe(true);
    const names = ['html', 'md', 'mhtml'].map((extension) => `${TITLE}.${extension}`);
    expect((await readdir(folder)).sort()).toEqual(['Bookmark.html', ...names]);
    const bookmark = await readFile(path.join(folder, 'Bookmark.html'), 'utf8');
    expect(bookmark).toContain(`<h1 dir="auto"><a href="${page.url()}">`);
  });
});

/** The text of a file, with long embedded images cut so that failures stay readable. */
function readable(content: Buffer): string {
  return content.toString().replace(/(data:image\/\w+;base64,[^"]{400})[^"]+/g, '$1…');
}
