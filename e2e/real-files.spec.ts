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

import { readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import en from '../_locales/en/messages.json' with { type: 'json' };
import images from './images.json' with { type: 'json' };
import { badge, clickMenu, openPopup, showButton } from './helpers';
import { expect, filesIn, test } from './real-files';

// In functions that run in the extension
declare const chrome: typeof browser;

const TITLE = 'How to keep web pages';
const PNG = Buffer.from(images['/images/shelf.png'], 'base64');
const IMAGE = { srcUrl: 'data:image/png;base64,' + images['/images/shelf.png'] };
const FOLDER_FAILED = `${en.errorSubfolderFailed.message} (FILE_FAILED)`;

const set = (worker: Worker, settings: object) =>
  worker.evaluate((values) => chrome.storage.sync.set(values), settings);

async function save(popup: Page, button: string): Promise<void> {
  await popup.locator(button).click();
  await expect(popup.locator('#status')).toHaveText(/^Saved ./, { timeout: 15_000 });
}

/** The name of the day, as it is in the names of screenshots, may change during a test. */
const withoutDay = (names: string[]) => names.map((name) => name.replace(/ \d{8}\]/, ' DAY]'));

const isFinished = (name: string) =>
  !name.endsWith('.crdownload') && !path.basename(name).startsWith('.');

const BOOKMARK = '<h1 dir="auto"><a href="http';

/** What each kind of file has to start with or contain. */
async function expectContent(folder: string, bookmark: string): Promise<void> {
  const names = await filesIn(folder);
  const others = names.filter((name) => name !== bookmark);
  for (const [ending, part] of [
    ['.html', '<h2>Choosing a format</h2>'],
    ['.md', '## Choosing a format'],
    ['.mhtml', 'Snapshot-Content-Location: '],
    ['].png', '\x89PNG'],
  ] as const) {
    const name = others.find((each) => each.endsWith(ending))!;
    expect(await readFile(path.join(folder, name), 'latin1')).toContain(part);
  }
  expect(await readFile(path.join(folder, bookmark), 'utf8')).toContain(BOOKMARK);
}

// The page and its bookmark have the same name.
const SECOND = `${TITLE} (1).html`;
const NAMES = [
  SECOND,
  `${TITLE} [screenshot 127.0.0.1 DAY].png`,
  `${TITLE}.html`,
  `${TITLE}.md`,
  `${TITLE}.mhtml`,
];

// A folder that is not there yet, in another one that is not there either
for (const subfolder of ['', 'Clips/New ones']) {
  test.describe(subfolder ? 'in a subfolder' : 'in Downloads itself', () => {
    let page: Page;
    test.beforeEach(async ({ context, worker, site }) => {
      await set(worker, { downloadSubfolder: subfolder });
      page = await context.newPage();
      await page.goto(site.url('article.html'));
    });

    test('the popup saves every kind of file', async ({ context, worker, downloads, site }) => {
      const popup = await openPopup(context, worker, page);
      await expect(popup.locator('#simplifiedPreview')).toBeEnabled();
      await save(popup, '#saveWholePageAsHtml');
      await save(popup, '#saveAsMhtml');
      await save(popup, '#saveAsBookmark');
      await save(popup, '#saveScreenshot');
      await popup.locator('#markdownPreview').click();
      await save(popup, '#saveWholePageAsHtml');
      const folder = path.join(downloads, subfolder);
      expect(withoutDay(await filesIn(folder))).toEqual(NAMES);
      await expectContent(folder, SECOND);

      await page.goto(site.url('images/shelf.png'));
      const other = await openPopup(context, worker, page);
      await other.locator('#title').fill('Shelf');
      await save(other, '#downloadFile');
      expect(await readFile(path.join(folder, 'Shelf.png'))).toEqual(PNG);
      expect(await filesIn(downloads)).toHaveLength(6);
    });

    test('the menu saves every kind of file', async ({ worker, downloads }) => {
      await page.bringToFront();
      for (const [item, info] of [
        ['page-html'],
        ['page-markdown'],
        ['page-complete'],
        ['page-bookmark'],
        ['page-screenshot'],
        ['image-save', IMAGE],
      ] as const) {
        const before = (await filesIn(downloads)).length;
        await clickMenu(worker, page, item, info);
        // Until its download has ended, a file has another name.
        const finished = async () => (await filesIn(downloads)).filter(isFinished).length;
        await expect.poll(finished, { timeout: 15_000 }).toBe(before + 1);
      }
      await expect.poll(async () => (await badge(worker)).text).toBe('✓');
      const folder = path.join(downloads, subfolder);
      // The image has no name of its own.
      expect(withoutDay(await filesIn(folder))).toEqual([...NAMES, `${TITLE}.png`]);
      await expectContent(folder, SECOND);
      expect(await readFile(path.join(folder, `${TITLE}.png`))).toEqual(PNG);
      expect(await filesIn(downloads)).toHaveLength(6);
    });

    test('the window saves every kind of file', async ({ context, worker, downloads }) => {
      await set(worker, { contextMenuAskFirst: true });
      for (const [item, info] of [
        ['page-html'],
        ['page-markdown'],
        ['page-complete'],
        ['page-bookmark'],
        ['page-screenshot'],
        ['image-save', IMAGE],
      ] as const) {
        await page.bringToFront();
        const window = await openWindow(context, () => clickMenu(worker, page, item, info));
        await window.locator('#title').fill(item);
        const closed = window.waitForEvent('close');
        await window.locator('#saveConfirmed').click();
        // It closes once the file is there.
        await closed;
      }
      const folder = path.join(downloads, subfolder);
      expect(withoutDay(await filesIn(folder))).toEqual([
        'image-save.png',
        'page-bookmark.html',
        'page-complete.mhtml',
        'page-html.html',
        'page-markdown.md',
        'page-screenshot [screenshot 127.0.0.1 DAY].png',
      ]);
      await expectContent(folder, 'page-bookmark.html');
      expect(await filesIn(downloads)).toHaveLength(6);
    });

    // Chrome refuses some file names, such as those of the .url files that bookmarks once were.
    test('a page and a link are saved as bookmarks', async ({ context, worker, downloads }) => {
      const popup = await openPopup(context, worker, page);
      await popup.locator('#title').fill('The page');
      await save(popup, '#saveAsBookmark');
      await page.bringToFront();
      const linkUrl = 'https://example.com/a?b=1&c=2';
      await clickMenu(worker, page, 'link-bookmark', { linkUrl, linkText: 'The link' });
      const folder = path.join(downloads, subfolder);
      await expect.poll(() => filesIn(folder)).toEqual(['The link.html', 'The page.html']);
      const contentOf = (name: string) => readFile(path.join(folder, name), 'utf8');
      expect(await contentOf('The page.html')).toContain(`<h1 dir="auto"><a href="${page.url()}">`);
      expect(await contentOf('The link.html')).toContain(
        '<h1 dir="auto"><a href="https://example.com/a?b=1&amp;c=2">The link</a></h1>',
      );
      await expect.poll(async () => (await badge(worker)).text).toBe('✓');
    });
  });
}

async function openWindow(context: BrowserContext, open: () => Promise<void>): Promise<Page> {
  const opened = context.waitForEvent('page', (each) => each.url().includes('/clipper.html'));
  await open();
  return opened;
}

test.describe('the name of a file', () => {
  const open = async (context: BrowserContext, address: string, title: string) => {
    const page = await context.newPage();
    await page.goto(address);
    await page.evaluate((text) => (document.title = text), title);
    return page;
  };

  test('can have what the disk would refuse', async ({ context, worker, downloads, site }) => {
    await set(worker, { downloadSubfolder: 'Clips/New' });
    const title = '👩‍👩‍👧 News: a/b | "quoted" \u201cand\u201d <more>? 🎉';
    const popup = await openPopup(context, worker, await open(context, site.url('plain.html'), title));
    await expect(popup.locator('#title')).toHaveValue(title);
    for (const button of ['#saveWholePageAsHtml', '#saveAsBookmark', '#saveAsMhtml']) await save(popup, button);
    const names = await filesIn(path.join(downloads, 'Clips/New'));
    expect(names.map((name) => path.extname(name))).toEqual(['.html', '.html', '.mhtml']);
    for (const name of names) {
      expect(name).toMatch(/News.*a.b.*quoted.*and.*more.*🎉( \(1\))?\.\w+$/u);
      expect(name).not.toMatch(/[:|"<>?/]/);
    }
    // It is the one that the user is told.
    await expect(popup.locator('#status bdi')).toHaveText(names.at(-1)!);
  });

  test('has no unknown characters, and not too many marks on a letter', async ({
    context,
    worker,
    downloads,
    site,
  }) => {
    const title = `Zalgo a${'\u0301'.repeat(40)}\u0378 end`;
    const page = await open(context, site.url('plain.html'), title);
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue(title);
    await popup.locator('#tags').fill(`b${'\u0301'.repeat(40)}`);
    await save(popup, '#saveAsBookmark');
    const [name] = await filesIn(downloads);
    expect(name!.normalize('NFD')).toMatch(/^Zalgo a\u0301{10} end \[b\u0301{10}\]\.html$/);
  });

  test('is cut if it is very long', async ({ context, worker, downloads, site }) => {
    const page = await open(context, site.url('plain.html'), 'Ein langer Titel 🎉 '.repeat(50));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue(/^Ein langer Titel/);
    for (const button of ['#saveWholePageAsHtml', '#saveAsMhtml', '#saveAsBookmark']) await save(popup, button);
    const names = await filesIn(downloads);
    expect(names.map((name) => path.extname(name)).sort()).toEqual(['.html', '.html', '.mhtml']);
    for (const name of names) expect(name).toMatch(/^(Ein langer Titel 🎉 ){5}/u);
  });

  test('gets a number if it is taken', async ({ context, worker, downloads, site }) => {
    const page = await open(context, site.url('plain.html'), 'Twice');
    const popup = await openPopup(context, worker, page);
    for (let time = 0; time < 2; time++) await save(popup, '#saveWholePageAsHtml');
    expect(await filesIn(downloads)).toEqual(['Twice (1).html', 'Twice.html']);
  });
});

test.describe('a file in the way of the subfolder', () => {
  test.beforeEach(async ({ worker, downloads }) => {
    await set(worker, { downloadSubfolder: 'Clips' });
    await writeFile(path.join(downloads, 'Clips'), 'Not a folder');
  });

  test('is the reason in the popup, and saving works once it is gone', async ({
    context,
    worker,
    downloads,
    site,
  }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await popup.locator('#saveWholePageAsHtml').click();
    await expect(popup.locator('#status')).toHaveText(FOLDER_FAILED);
    expect(await filesIn(downloads)).toEqual(['Clips']);
    await rm(path.join(downloads, 'Clips'));
    await save(popup, '#saveWholePageAsHtml');
    expect(await filesIn(downloads)).toEqual([`Clips/${TITLE}.html`]);
  });

  test('is the reason also for a file from the web', async ({ context, worker, downloads, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('images/shelf.png'));
    const popup = await openPopup(context, worker, page);
    await popup.locator('#title').fill('Shelf');
    await popup.locator('#downloadFile').click();
    await expect(popup.locator('#status')).toHaveText(FOLDER_FAILED);
    expect(await filesIn(downloads)).toEqual(['Clips']);
  });

  test('is the reason at the toolbar button', async ({ context, worker, downloads, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await clickMenu(worker, page, 'page-bookmark');
    await expect.poll(() => badge(worker)).toEqual({ text: '!', title: FOLDER_FAILED });
    await rm(path.join(downloads, 'Clips'));
    await clickMenu(worker, page, 'page-bookmark');
    await expect.poll(async () => (await badge(worker)).text).toBe('✓');
    expect(await filesIn(downloads)).toEqual([`Clips/${TITLE}.html`]);
  });

  test('is the reason in the small window', async ({ context, worker, site }) => {
    await showButton(worker, false);
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const window = await openWindow(context, () => clickMenu(worker, page, 'page-bookmark'));
    await expect(window.getByRole('alert')).toHaveText(FOLDER_FAILED);
  });

  test('is the reason in the window for title and tags', async ({ context, worker, downloads, site }) => {
    await set(worker, { contextMenuAskFirst: true });
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const window = await openWindow(context, () => clickMenu(worker, page, 'page-bookmark'));
    await window.locator('#saveConfirmed').click();
    await expect(window.locator('#status')).toHaveText(FOLDER_FAILED);
    await rm(path.join(downloads, 'Clips'));
    const closed = window.waitForEvent('close');
    await window.locator('#saveConfirmed').click();
    await closed;
    expect(await filesIn(downloads)).toEqual([`Clips/${TITLE}.html`]);
  });
});

test.describe('a file from the web that comes slowly', () => {
  let address: string;
  let stop: () => Promise<unknown>;
  test.beforeEach(async () => {
    let asked = 0;
    const server = createServer((_request, response) => {
      response.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' });
      // The tab gets all of it, the download only the beginning.
      if (++asked === 1) response.end(PNG);
      else response.write(Buffer.alloc(100_000));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    address = `http://127.0.0.1:${(server.address() as AddressInfo).port}/film.png`;
    stop = () => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    };
  });
  test.afterEach(() => stop());

  test('can be paused and then cancelled, without a message', async ({ context, worker, downloads }) => {
    const page = await context.newPage();
    await page.goto(address);
    const popup = await openPopup(context, worker, page);
    await popup.locator('#downloadFile').click();
    const newest = () =>
      worker.evaluate(async () => (await chrome.downloads.search({ orderBy: ['-startTime'], limit: 1 }))[0]);
    await expect.poll(async () => (await newest())?.bytesReceived).toBe(100_000);
    const { id } = (await newest())!;
    await worker.evaluate((id) => chrome.downloads.pause(id), id);
    await expect(popup.locator('#downloadFile')).toHaveClass(/is-saving/);
    await worker.evaluate((id) => chrome.downloads.cancel(id), id);
    // Chrome still calls it paused.
    expect(await newest()).toMatchObject({ state: 'interrupted', paused: true, error: 'USER_CANCELED' });
    // Sooner than the 5 seconds after which a file counts as saved
    await expect(popup.locator('#downloadFile')).not.toHaveClass(/is-saving/, { timeout: 2_000 });
    await expect(popup.locator('#status')).toHaveText('');
    expect((await badge(worker)).text).toBe('');
    // Chrome removes the unfinished file a moment after it has said so.
    await expect.poll(() => filesIn(downloads)).toEqual([]);
  });
});
