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

import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import en from '../_locales/en/messages.json' with { type: 'json' };
import type { MenuClick } from '../src/background/menu';
import { expect, test } from './fixture';
import images from './images.json' with { type: 'json' };
import {
  badge,
  clickMenu,
  frameIdOf,
  holdEnter,
  clipboardOf,
  leftBehind,
  restart,
  savedFiles,
  showButton,
  sourceOf,
  stopBackground,
  textsOutside,
  useLongWords,
  withoutPopup,
} from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const TITLE = 'How to keep web pages';
const CLEAN = { hiddenPages: 0, session: {} };

const askFirst = (worker: Worker, more: object = {}) =>
  worker.evaluate(
    (settings) => chrome.storage.sync.set({ contextMenuAskFirst: true, ...settings }),
    more,
  );

async function openSite(context: BrowserContext, address: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(address);
  return page;
}

/** Chooses an item, and returns the window that it opens. For "edit", that is in place of the popup. */
async function openWith(
  context: BrowserContext,
  worker: Worker,
  page: Page,
  item: string,
  info?: Omit<MenuClick, 'menuItemId'>,
): Promise<Page> {
  await page.bringToFront();
  if (item === 'edit') await withoutPopup(worker);
  const opened = context.waitForEvent('page', (each) => each.url().includes('/clipper.html'));
  await clickMenu(worker, page, item, info);
  const window = await opened;
  await expect(window.locator('#title')).toBeVisible();
  return window;
}

const type = async (window: Page, title: string, tags: string) => {
  await window.locator('#title').fill(title);
  await window.locator('#tags').fill(tags);
};
/** The window may be gone before the key is up again. */
const escape = (window: Page) => window.keyboard.press('Escape').catch(() => {});
const preview = (window: Page) => window.frameLocator('#preview').locator('body');

/** The only file saved so far. */
async function onlyFile(worker: Worker) {
  await expect.poll(async () => (await savedFiles(worker)).length).toBe(1);
  const [file] = await savedFiles(worker);
  return { ...file!, text: file!.content.toString() };
}

const select = (page: Page) =>
  page.evaluate(() => getSelection()!.selectAllChildren(document.getElementById('pick')!));

test.describe('"Edit and save…" without a popup', () => {
  test('saves the page with another title and other tags', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    const window = await openWith(context, worker, page, 'edit');
    await expect(window.locator('#title')).toHaveValue(TITLE);
    await expect(window.locator('#title')).toBeFocused();
    await expect(preview(window)).toContainText('Choosing a format');
    // From here on, only the window has it.
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
    await expect.poll(async () => (await badge(worker)).text).toBe('');
    await type(window, 'My own title', 'later, reading');
    await window.locator('#markdownPreview').click();
    await window.locator('#saveWholePageAsHtml').click();
    await expect(window.locator('#status')).toContainText('My own title');
    const { name, text } = await onlyFile(worker);
    expect(name).toBe('My own title [later reading].md');
    expect(text).toMatch(/^---\nurl: "http[^]+tags:\s[^]*later[^]*reading[^]*\n---\n/);
    expect(text).toContain('## Choosing a format');
    // It stays for more.
    await window.locator('#saveAsBookmark').click();
    await expect(window.locator('#status')).toContainText('My own title [later reading].html');
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
  });

  test('stays with its page and its text when the tab goes on', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    const window = await openWith(context, worker, page, 'edit');
    await type(window, 'Mine', 'later');
    await page.goto(site.url('tall.html'));
    await window.locator('#saveScreenshot').click();
    await expect(window.locator('#status')).toHaveText(en.errorTabWentOn.message);
    await expect(window.locator('#title')).toHaveValue('Mine');
    await expect(preview(window)).toContainText('Choosing a format');
    await window.locator('#saveWholePageAsHtml').click();
    const { name, text } = await onlyFile(worker);
    expect(name).toBe('Mine [later].html');
    expect(text).toContain('article.html');
    expect(text).toContain('Choosing a format');
    expect(text).not.toContain('Tall page');

    await page.close();
    for (const id of ['#saveScreenshot', '#saveFullScreenshot', '#saveAsMhtml'])
      await expect(window.locator(id)).toBeDisabled();
    await window.locator('#saveAsBookmark').click();
    await expect.poll(async () => (await savedFiles(worker)).length).toBe(2);
    const bookmark = (await savedFiles(worker))[1]!;
    expect(bookmark.name).toBe('Mine [later].html');
    expect(bookmark.content.toString()).toMatch(/<h1 dir="auto"><a href="[^"]+\/article\.html">/);
  });

  test('saves once while Enter is held', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    const window = await openWith(context, worker, page, 'edit');
    await expect(preview(window)).toContainText('Choosing a format');
    await window.locator('#saveAsBookmark').focus();
    await holdEnter(window);
    await expect(window.locator('#status')).toContainText('.html');
    expect(await savedFiles(worker)).toHaveLength(1);
  });

  test('takes pictures of the page behind it', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('tall.html'));
    const window = await openWith(context, worker, page, 'edit');
    await window.locator('#saveScreenshot').click();
    await expect(window.locator('#status')).toContainText('.png');
    await window.locator('#saveFullScreenshot').click();
    await expect.poll(async () => (await savedFiles(worker)).length, { timeout: 15_000 }).toBe(2);
    const heights = (await savedFiles(worker)).map(({ content }) => content.readUInt32BE(20));
    expect(heights).toEqual([720, 2400]);
    // Not when somebody presses Enter or Escape
    await window.locator('#title').press('Enter');
    await window.locator('#title').press('Escape');
    await expect(window.locator('#title')).toBeVisible();
    expect(await savedFiles(worker)).toHaveLength(2);
  });

  test('opens with what is selected, which can be copied', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('selection.html'));
    await select(page);
    const window = await openWith(context, worker, page, 'edit', { selectionText: 'Only this' });
    await expect(window.locator('#simplifiedPreview')).toHaveText(en.modeSelection.message);
    await expect(preview(window)).toContainText('The picked part');
    await expect(preview(window)).not.toContainText('not selected');
    await window.locator('#copyPreview').click();
    await expect(window.locator('#status')).toHaveText(en.copiedLabel.message);
    const copied = await clipboardOf(context, page);
    expect(copied['text/plain']!.trim()).toMatch(/^The picked part\n+Only this text and this link are selected\.$/);
    expect(copied['text/html']).toContain(`src="${site.url('images/picked.png')}"`);
    expect(copied['text/html']).not.toContain('not selected');
  });

  test('has the page if the frame in which something was selected is gone', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('plain.html'));
    const window = await openWith(context, worker, page, 'edit', { selectionText: 'Gone', frameId: 9999 });
    await expect(preview(window)).toContainText('Three');
    await expect(window.locator('#previewMessage')).toHaveText('');
    await window.locator('#saveWholePageAsHtml').click();
    const { name, text } = await onlyFile(worker);
    expect(name).toBe('Useful links.html');
    expect(text).toContain('<h1>Links</h1>');
  });

  test('has the whole page around a frame in which something is selected', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    const elsewhere = site.url('elsewhere/selection.html').replace('127.0.0.1', 'localhost');
    await page.evaluate((src) => {
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
      getSelection()!.selectAllChildren(document.querySelector('p')!);
      return new Promise((resolve) => (frame.onload = resolve));
    }, elsewhere);
    const { tabId } = await sourceOf(worker, page);
    const frameId = await frameIdOf(worker, tabId, 'localhost');
    await page.frames()[1]!.evaluate(() => {
      const pick = document.getElementById('pick')!;
      pick.querySelector('a')!.setAttribute('href', 'linked');
      pick.querySelector('img')!.setAttribute('src', 'picked.png');
      getSelection()!.selectAllChildren(pick);
    });
    const window = await openWith(context, worker, page, 'edit', { selectionText: 'Only this', frameId });
    await expect(window.locator('#title')).toHaveValue(TITLE);
    await expect(preview(window)).toContainText('The picked part');
    await expect(preview(window)).not.toContainText('Choosing a format');
    const picture = preview(window).getByAltText('Picked picture');
    await expect(picture).toHaveAttribute('src', new URL('picked.png', elsewhere).href);
    await window.locator('#fullPreview').click();
    await expect(preview(window)).toContainText('Choosing a format');
    await expect(preview(window)).not.toContainText('The picked part');
    await window.locator('#saveWholePageAsHtml').click();
    await expect(window.locator('#status')).toContainText('.html');
    await window.locator('#simplifiedPreview').click();
    await window.locator('#saveWholePageAsHtml').click();
    await expect.poll(async () => (await savedFiles(worker)).length).toBe(2);
    const [full, selection] = (await savedFiles(worker)).map(({ content }) => content.toString());
    expect(full).toContain('Choosing a format');
    expect(selection).toContain('The picked part');
    expect(selection).toContain(`href="${new URL('linked', elsewhere)}"`);
  });

  test('reads the page itself if that is still loading, but no other one', async ({ context, worker, site }) => {
    const page = await context.newPage();
    // Never comes
    await page.route('**/slow.js', () => {});
    await page.route('**/loading.html', (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: '<title>Loading</title><p>Text</p><script src="/slow.js"></script>',
      }),
    );
    await page.goto(site.url('loading.html'), { waitUntil: 'commit' });
    const window = await openWith(context, worker, page, 'edit');
    await window.locator('#title').fill('Mine');
    await page.goto(site.url('article.html'));
    await expect(window.locator('#previewMessage')).toHaveText(en.errorTabChanged.message);
    await expect(window.locator('#title')).toHaveValue('Mine');
    await window.locator('#saveAsBookmark').click();
    await expect(window.locator('#status')).toHaveText(en.errorTabChanged.message);
    expect(await savedFiles(worker)).toEqual([]);
  });
});

test('windows have room for long words', async ({ context, worker, site }) => {
  await context.addInitScript(useLongWords);
  const page = await openSite(context, site.url('article.html'));
  const edit = await openWith(context, worker, page, 'edit');
  await expect(preview(edit)).toContainText('Choosing a format');
  await askFirst(worker);
  const confirm = await openWith(context, worker, page, 'page-html');
  await expect(preview(confirm)).toContainText('Choosing a format');
  for (const window of [edit, confirm]) {
    // The user can make it narrow.
    await window.setViewportSize({ width: 400, height: 640 });
    expect(await textsOutside(window, 'button')).toEqual([]);
  }
});

test('no window waits for ever for a picture', async ({ context, worker, site }) => {
  const page = await context.newPage();
  // Until this is there, nothing of the page is on screen.
  await page.route('**/slow.css', () => {});
  await page.route('**/blank.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Blank</title><link rel="stylesheet" href="/slow.css"><p>Some text</p>',
    }),
  );
  await page.goto(site.url('blank.html'), { waitUntil: 'commit' });
  const window = await openWith(context, worker, page, 'edit');
  await expect(window.locator('#title')).toHaveValue('Blank');
  await expect(preview(window)).toContainText('Some text');
});

test.describe('asking first', () => {
  for (const item of ['page-html', 'page-markdown'])
    test(`says that a page has no content, and can save it nevertheless (${item})`, async ({ context, worker, site }) => {
      await askFirst(worker);
      await context.route('**/unreadable.html', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: '<title>Mail</title><iframe srcdoc="<p>All of the text</p>"></iframe>',
        }),
      );
      const page = await openSite(context, site.url('unreadable.html'));
      const window = await openWith(context, worker, page, item);
      await expect(window.locator('#previewMessage')).toHaveText(en.noContentExtracted.message);
      await window.locator('#saveConfirmed').click();
      expect((await onlyFile(worker)).name).toMatch(/^Mail\./);
    });

  for (const [item, shows, name, part] of [
    ['page-html', 'Choosing a format', 'Mine [later].html', '<h2>Choosing a format</h2>'],
    ['page-markdown', '## Choosing a format', 'Mine [later].md', '## Choosing a format'],
    ['page-complete', 'Choosing a format', 'Mine [later].mhtml', 'Snapshot-Content-Location'],
  ] as const)
    test(`shows and saves the page (${item})`, async ({ context, worker, site }) => {
      await askFirst(worker);
      const page = await openSite(context, site.url('article.html'));
      const window = await openWith(context, worker, page, item);
      await expect(preview(window)).toContainText(shows);
      await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
      expect(await savedFiles(worker)).toEqual([]);
      // Whatever the tab does meanwhile
      await page.goto(site.url('tall.html'));
      await type(window, 'Mine', 'later');
      const closed = window.waitForEvent('close');
      await window.locator('#tags').press('Enter');
      await closed;
      const file = await onlyFile(worker);
      expect(file.name).toBe(name);
      expect(file.text).toContain(part);
      expect(file.text).toContain('article.html');
      expect(file.text).not.toContain('tall.html');
      await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
    });

  test('shows and saves the selection', async ({ context, worker, site }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('selection.html'));
    await select(page);
    const window = await openWith(context, worker, page, 'selection-html');
    await expect(preview(window)).toContainText('The picked part');
    await expect(preview(window)).not.toContainText('not selected');
    // The tab is not needed any more.
    await page.close();
    await type(window, 'Mine', '');
    await window.locator('#saveConfirmed').click();
    const { name, text } = await onlyFile(worker);
    expect(name).toBe('Mine.html');
    expect(text).toContain('The picked part');
    expect(text).not.toContain('not selected');
  });

  for (const [item, height] of [['page-screenshot', 720], ['page-full-screenshot', 2400]] as const)
    test(`shows and saves the picture (${item})`, async ({ context, worker, site }) => {
      await askFirst(worker);
      const page = await openSite(context, site.url('tall.html'));
      const window = await openWith(context, worker, page, item);
      const image = window.locator('#previewPicture img');
      await expect
        .poll(() => image.evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]))
        .toEqual([1280, height]);
      await expect(window.locator('#tags')).toHaveValue(/^screenshot, 127\.0\.0\.1, \d{8}$/);
      const shown = await image.getAttribute('src');
      await page.goto(site.url('article.html'));
      await window.locator('#title').fill('Mine');
      await window.locator('#saveConfirmed').click();
      const { name, content } = await onlyFile(worker);
      // The tags are there once.
      expect(name).toMatch(/^Mine \[screenshot 127\.0\.0\.1 \d{8}\]\.png$/);
      expect(shown).toBe(`data:image/png;base64,${content.toString('base64')}`);
      await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
    });

  test('shows and saves an image', async ({ context, worker, site }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('article.html'));
    const srcUrl = `data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="90" height="60"/>')}`;
    const window = await openWith(context, worker, page, 'image-save', { srcUrl });
    const image = window.locator('#previewPicture img');
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(90);
    await type(window, 'Mine', 'later');
    await window.locator('#saveConfirmed').click();
    expect(await onlyFile(worker)).toMatchObject({ name: 'Mine [later].svg' });
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
  });

  for (const [item, address] of [['page-bookmark', ''], ['link-bookmark', 'https://e.com/b?c=1#d']] as const)
    test(`shows and saves the address (${item})`, async ({ context, worker, site }) => {
      await askFirst(worker);
      const page = await openSite(context, site.url('article.html'));
      const url = address || page.url();
      const window = await openWith(context, worker, page, item, { linkUrl: address });
      await expect(window.locator('#previewAddress')).toHaveText(url);
      await page.goto(site.url('tall.html'));
      await type(window, 'Mine', 'later');
      await window.locator('#saveConfirmed').click();
      const { name, text } = await onlyFile(worker);
      expect(name).toBe('Mine [later].html');
      expect(text).toContain(`<h1 dir="auto"><a href="${url}">`);
      // The page is not on screen any more. The picture was taken before.
      expect(text.includes('data-screenshot="data:image/jpeg')).toBe(item === 'page-bookmark');
    });

  for (const how of ['Cancel', 'Escape', 'Escape in the preview', 'its own button'])
    test(`saves nothing if it is closed with ${how}`, async ({ context, worker, site }) => {
      await askFirst(worker);
      const page = await openSite(context, site.url('article.html'));
      const window = await openWith(context, worker, page, 'page-html');
      await expect(preview(window)).toContainText('Choosing a format');
      const closed = window.waitForEvent('close');
      if (how === 'Cancel') await window.locator('#cancelSaving').click();
      else if (how === 'Escape') await escape(window);
      else if (how === 'its own button') await window.close();
      else {
        await window.locator('#preview').click();
        await escape(window);
      }
      await closed;
      await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
      expect(await savedFiles(worker)).toEqual([]);
      expect(await badge(worker)).toEqual({ text: '', title: en.appLauncher.message });
    });
});

test.describe('a window', () => {
  test('has its own content if there are two', async ({ context, worker, site }) => {
    await askFirst(worker);
    const first = await openSite(context, site.url('article.html'));
    const second = await openSite(context, site.url('tall.html'));
    const one = await openWith(context, worker, first, 'page-html');
    const two = await openWith(context, worker, second, 'page-screenshot');
    await expect(two.locator('#title')).toHaveValue('Tall page');
    await expect(one.locator('#title')).toHaveValue(TITLE);
    await one.locator('#title').fill('One');
    await two.locator('#title').fill('Two');
    await one.locator('#saveConfirmed').click();
    await two.locator('#saveConfirmed').click();
    await expect.poll(async () => (await savedFiles(worker)).length).toBe(2);
    const files = await savedFiles(worker);
    const [html, png] = files[0]!.name.endsWith('.html') ? files : files.toReversed();
    expect(html!.name).toMatch(/^One.*\.html$/);
    expect(html!.content.toString()).toContain('Choosing a format');
    expect(png!.name).toMatch(/^Two.*\.png$/);
  });

  const finished = (part: Page) =>
    part.evaluate(async () => {
      const items = await chrome.downloads.search({ state: 'complete' });
      return items.length;
    });

  test('works on after the background was stopped', async ({ context, worker, extensionPage, site }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('article.html'));
    const window = await openWith(context, worker, page, 'page-screenshot');
    await expect(window.locator('#title')).toHaveValue(TITLE);
    await stopBackground(context, extensionPage);
    await window.locator('#title').fill('Mine');
    const closed = window.waitForEvent('close');
    await window.locator('#saveConfirmed').click();
    await closed;
    expect(await finished(extensionPage)).toBe(1);
  });

  test('gets its content also if the background was stopped before that', async ({
    context,
    worker,
    extensionPage,
    site,
  }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('article.html'));
    await page.bringToFront();
    const address = worker.evaluate(
      () =>
        new Promise<string>((resolve) => {
          chrome.windows.create = (async ({ url }: { url: string }) => {
            setTimeout(() => resolve(url));
            return { id: 1 };
          }) as never;
          chrome.windows.get = (async () => ({ id: 1 })) as never;
        }),
    );
    await clickMenu(worker, page, 'page-html');
    const url = await address;
    await restart(context, extensionPage);
    const window = await openSite(context, url);
    await expect(window.locator('#title')).toHaveValue(TITLE);
    await expect(preview(window)).toContainText('Choosing a format');
    await window.locator('#saveConfirmed').click();
    await expect.poll(() => finished(extensionPage)).toBe(1);
  });

  test('loses nothing when saving fails', async ({ context, worker, site }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('article.html'));
    const window = await openWith(context, worker, page, 'page-screenshot');
    await type(window, 'Mine', 'later');
    await worker.evaluate(() => {
      const { download } = chrome.downloads;
      chrome.downloads.download = (async () => {
        chrome.downloads.download = download;
        throw new Error('Disk full');
      }) as typeof download;
    });
    await window.locator('#saveConfirmed').click();
    await expect(window.locator('#status')).toHaveText(`${en.errorSaveFailed.message} (Disk full)`);
    await expect(window.locator('#title')).toHaveValue('Mine');
    await expect.poll(async () => (await badge(worker)).text).toBe('');
    await window.locator('#saveConfirmed').click();
    expect((await onlyFile(worker)).name).toBe('Mine [later].png');
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
  });

  // A picture with a lot after its end. The pattern shows whether parts are mixed up.
  const pictureOf = (size: number) => {
    const png = Buffer.from(images['/images/shelf.png'], 'base64');
    return Buffer.concat([png, Buffer.from(Uint8Array.from({ length: size }, (_, n) => n % 251))]);
  };
  const addressOf = (picture: Buffer) => `data:image/png;base64,${picture.toString('base64')}`;

  for (const item of ['page-screenshot', 'page-full-screenshot', 'page-complete', 'image-save'])
    test(`loses nothing if it is closed right after the press (${item})`, async ({ context, worker, site }) => {
      await askFirst(worker);
      const page = await openSite(context, site.url('article.html'));
      const srcUrl = addressOf(pictureOf(3_000_000));
      const window = await openWith(context, worker, page, item, item === 'image-save' ? { srcUrl } : {});
      await window.locator('#title').fill('Mine');
      const closed = window.waitForEvent('close');
      await window
        .evaluate(() => {
          document.getElementById('saveConfirmed')!.click();
          window.close();
        })
        .catch(() => {});
      await closed;
      const file = await onlyFile(worker);
      expect(file.name).toMatch(/^Mine/);
      if (item === 'image-save') expect(file.content.equals(pictureOf(3_000_000))).toBe(true);
      await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
    });

  test('asks before it is closed while a large file is on its way', async ({ context, worker, site }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('article.html'));
    const picture = pictureOf(10_000_000);
    const window = await openWith(context, worker, page, 'image-save', { srcUrl: addressOf(picture) });
    const image = window.locator('#previewPicture img');
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1);
    const asked: string[] = [];
    window.on('dialog', (dialog) => {
      asked.push(dialog.type());
      void dialog.dismiss();
    });
    // The parts wait for a word from the test.
    await window.evaluate(() => {
      const { sendMessage } = chrome.runtime;
      const go = new Promise<void>((resolve) => addEventListener('go', () => resolve()));
      chrome.runtime.sendMessage = (async (message: { target: string }) => {
        if (message.target === 'workspace') await go;
        return sendMessage(message);
      }) as never;
    });
    const closed = window.waitForEvent('close');
    await window.locator('#saveConfirmed').click();
    await window.close({ runBeforeUnload: true });
    await expect.poll(() => asked).toEqual(['beforeunload']);
    await window.evaluate(() => void dispatchEvent(new Event('go')));
    // It closes itself, without asking again.
    await closed;
    expect(asked).toHaveLength(1);
    expect((await onlyFile(worker)).content.equals(picture)).toBe(true);
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
  });

  test('has nothing to save when it is loaded again', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    const window = await openWith(context, worker, page, 'edit');
    const address = window.url();
    expect(address).toMatch(/\/clipper\.html\?[0-9a-f-]{36}$/);
    await window.reload();
    await expect(window.getByRole('alert')).toHaveText(en.nothingToSave.message);
    await expect(window.locator('input, button')).toHaveCount(0);
    const other = await openSite(context, address);
    await expect(other.getByRole('alert')).toHaveText(en.nothingToSave.message);
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
  });

  test('runs nothing of an image it shows', async ({ context, worker, site }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('plain.html'));
    const requests: string[] = [];
    context.on('request', (request) => requests.push(request.url()));
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50" onload="fetch('https://e.com/onload')">
      <script>document.title = 'hacked'; fetch('https://e.com/script')</script>
      <image href="https://e.com/image.png" width="9" height="9"/>
      <foreignObject width="50" height="50"><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://e.com/frame"></iframe></foreignObject>
    </svg>`;
    const srcUrl = `data:image/svg+xml,${encodeURIComponent(svg)}`;
    const window = await openWith(context, worker, page, 'image-save', { srcUrl });
    const image = window.locator('#previewPicture img');
    await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(50);
    await window.waitForTimeout(300);
    await expect(window).toHaveTitle('TagSpaces Web Clipper');
    expect(requests.filter((url) => url.startsWith('https://e.com/'))).toEqual([]);
  });

  test('says why something failed if the toolbar button is hidden', async ({ context, worker }) => {
    await showButton(worker, false);
    const page = await openSite(context, 'chrome://version');
    const opened = context.waitForEvent('page');
    await clickMenu(worker, page, 'page-html');
    const window = await opened;
    await expect(window.getByRole('alert')).toHaveText(en.errorRestrictedPage.message);
    // The next reason has the same window.
    await clickMenu(worker, page, 'link-bookmark', { linkUrl: 'file:///a' });
    await expect(window.getByRole('alert')).toHaveText(en.errorLocalLink.message);
    await clickMenu(worker, page, 'image-save', { srcUrl: 'ftp://e.com/a.png' });
    await expect(window.getByRole('alert')).toHaveText(en.errorImageFailed.message);
    const isWindow = (each: Page) => each.url().includes('/clipper.html');
    expect(context.pages().filter(isWindow)).toHaveLength(1);
    expect(await badge(worker)).toEqual({ text: '', title: en.appLauncher.message });
    const closed = window.waitForEvent('close');
    await escape(window);
    await closed;
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
  });

  test('can be small, or have large text', async ({ context, worker, site }) => {
    await askFirst(worker);
    const page = await openSite(context, site.url('article.html'));
    const confirm = await openWith(context, worker, page, 'page-html');
    const edit = await openWith(context, worker, page, 'edit');
    for (const [window, last] of [[confirm, '#cancelSaving'], [edit, '#saveAsBookmark']] as const)
      // 290 × 380 is what is left of the window at 200 %.
      for (const [width, height] of [[290, 380], [580, 300], [1200, 900]] as const) {
        await window.setViewportSize({ width, height });
        const root = window.locator('#clipper');
        expect(await root.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
        await window.locator(last).scrollIntoViewIfNeeded();
        await expect(window.locator(last)).toBeInViewport({ ratio: 1 });
        const { height: shown } = (await window.locator('#previewBox').boundingBox())!;
        expect(shown).toBeGreaterThan(80);
      }
  });
});
