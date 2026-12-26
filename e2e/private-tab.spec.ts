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

// What sites get to know of a private tab. Pages of the extension are not private in Chrome,
// so they have the cookies of the normal windows.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import en from '../_locales/en/messages.json' with { type: 'json' };
import { expect, test } from './fixture';
import {
  allowPrivate,
  clickMenu,
  editInPopup,
  leftBehind,
  openPopup,
  savedFiles,
  withoutPopup,
} from './helpers';
import images from './images.json' with { type: 'json' };

// In functions that run in the extension
declare const chrome: typeof browser;

const ALL = ['audio', 'img', 'picture', 'poster', 'srcset', 'style', 'svg', 'video'];

/** Opens a page in a window of its own, with a part of it selected. */
async function openTab(worker: Worker, url: string, incognito: boolean): Promise<number> {
  const id = await worker.evaluate(
    async (options) => (await chrome.windows.create(options))!.tabs![0]!.id!,
    { url, incognito },
  );
  const read = () =>
    worker.evaluate(
      async (tabId) => {
        const target = { tabId };
        const func = () => {
          getSelection()!.selectAllChildren(document.getElementById('pick')!);
          return document.readyState;
        };
        const [injected] = await chrome.scripting.executeScript({ target, func });
        return [injected!.result, (await chrome.tabs.get(tabId)).incognito];
      },
      id,
    ).catch(() => []);
  await expect.poll(read).toEqual(['complete', incognito]);
  return id;
}

for (const incognito of [true, false])
  test.describe(incognito ? 'a private tab' : 'a normal tab', () => {
    let worker: Worker;
    let tabId: number;
    /** Which files the extension asks for to show this, by the way the page shows them. */
    let asked: (part: Page) => Promise<string[]>;

    test.beforeEach(async ({ context, site }) => {
      worker = await allowPrivate(context);
      await worker.evaluate(() => chrome.storage.sync.set({ contextMenuAskFirst: true }));
      tabId = await openTab(worker, site.url('media.html'), incognito);
      asked = async (part) => {
        let count: number;
        do {
          count = site.requests.length;
          // Backgrounds are only asked for once they are on screen.
          await part.screenshot();
          await part.waitForTimeout(500);
        } while (count !== site.requests.length);
        const files = site.requests.splice(0).map((path) => /^\/seen\/(\w+)/.exec(path)?.[1]);
        return [...new Set(files)].filter((file) => file !== undefined).sort();
      };
    });

    const expected = incognito ? [] : ALL;
    const expectedSimplified = incognito ? [] : ['img', 'picture', 'srcset', 'svg'];
    const preview = (part: Page) => part.frameLocator('#preview').locator('body');

    async function checkModes(part: Page): Promise<void> {
      // It opens with the selection.
      await expect(preview(part)).toContainText('the end of the text');
      await expect(preview(part).getByAltText('A plain picture')).toBeAttached();
      expect(await asked(part)).toEqual(expected);
      await part.locator('#fullPreview').click();
      await expect(preview(part)).toContainText('the end of the text');
      expect(await asked(part)).toEqual(expected);
      await part.locator('#markdownPreview').click();
      await expect(preview(part).locator('pre')).toContainText('the end of the text');
      expect(await asked(part)).toEqual([]);
    }

    test('is shown in the popup', async ({ context }) => {
      await checkModes(await openPopup(context, worker, tabId));
      // Without the selection
      await worker.evaluate(
        (id) =>
          chrome.scripting.executeScript({
            target: { tabId: id },
            func: () => getSelection()!.removeAllRanges(),
          }),
        tabId,
      );
      const popup = await openPopup(context, worker, tabId);
      await expect(popup.locator('#simplifiedPreview')).toHaveAttribute('aria-pressed', 'true');
      await expect(preview(popup)).toContainText('the end of the text');
      expect(await asked(popup)).toEqual(expectedSimplified);
    });

    const openWith = async (context: BrowserContext, item: string) => {
      const opened = context.waitForEvent('page', (each) => each.url().includes('/clipper.html'));
      const selectionText = /edit|selection/.test(item) ? 'All kinds' : undefined;
      await clickMenu(worker, tabId, item, { selectionText });
      const window = await opened;
      await expect(window.locator('#title')).toHaveValue(/All kinds of pictures/);
      return window;
    };

    test('is shown in the popup that the menu opens', async ({ context }) => {
      const inPopup = await editInPopup(context, worker, tabId, { selectionText: 'All kinds' });
      const shown = () =>
        inPopup(() => {
          const frame = document.querySelector<HTMLIFrameElement>('#preview');
          return [
            document.querySelector<HTMLInputElement>('#title')?.value,
            frame?.contentDocument?.body?.textContent,
          ];
        });
      await expect
        .poll(shown)
        .toEqual([
          expect.stringContaining('All kinds of pictures'),
          expect.stringContaining('the end of the text'),
        ]);
      const pages = context.pages().map((page) => page.url());
      expect(pages.filter((url) => url.includes('/clipper.html'))).toEqual([]);
    });

    test('is shown in a window', async ({ context }) => {
      await withoutPopup(worker);
      await checkModes(await openWith(context, 'edit'));
      for (const [item, requests] of [
        ['page-html', expectedSimplified],
        ['selection-html', expected],
        ['page-complete', expected],
        ['page-markdown', []],
        ['page-screenshot', []],
        ['page-bookmark', []],
      ] as const) {
        const window = await openWith(context, item);
        expect([item, await asked(window)]).toEqual([item, requests]);
        await window.close();
      }
    });
  });

test.describe('"Download File"', () => {
  const PNG = Buffer.from(images['/images/shelf.png'], 'base64');
  const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
  /** Every request, with the cookie that came along. */
  let requests: string[];
  let origin: string;
  let server: ReturnType<typeof createServer>;

  test.beforeAll(async () => {
    server = createServer((request, response) => {
      const { pathname } = new URL(request.url!, 'http://127.0.0.1');
      const { cookie } = request.headers;
      requests.push(`${pathname} ${cookie ?? 'none'}`);
      const send = (status: number, type: string, content: string | Buffer, more = {}) =>
        response.writeHead(status, { 'Content-Type': type, ...more }).end(content);
      const as = /^\/be\/(\w+)$/.exec(pathname)?.[1];
      if (as) return send(200, 'text/html', `Now ${as}`, { 'Set-Cookie': `window=${as}; Path=/` });
      if (pathname === '/login') return send(200, 'text/html', '<title>Log in</title>');
      if (pathname === '/redirected.png' && !cookie) return send(302, '', '', { Location: '/login' });
      if (pathname === '/refused.png' && !cookie) return send(403, 'image/png', PNG);
      if (pathname.endsWith('.png')) return send(200, 'image/png', PNG);
      if (pathname.endsWith('.pdf')) return send(200, 'application/pdf', PDF);
      send(404, 'text/plain', 'Not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  test.afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  /** Has a cookie in each kind of window, and opens a file in one of them. */
  async function openFile(context: BrowserContext, path: string, incognito: boolean) {
    requests = [];
    const worker = await allowPrivate(context);
    const open = async (url: string, isPrivate: boolean) => {
      const id = await worker.evaluate(
        async (options) => (await chrome.windows.create(options))!.tabs![0]!.id!,
        { url, incognito: isPrivate },
      );
      const read = () => worker.evaluate(async (tabId) => (await chrome.tabs.get(tabId)).status, id);
      await expect.poll(read).toBe('complete');
      return id;
    };
    await open(`${origin}/be/normal`, false);
    await open(`${origin}/be/private`, true);
    const popup = await openPopup(context, worker, await open(origin + path, incognito));
    await popup.locator('#title').fill('Mine');
    // From here on, only what the extension asks for
    requests = [];
    await popup.locator('#downloadFile').click();
    return { worker, popup };
  }
  const forFiles = () => requests.filter((request) => !request.startsWith('/favicon'));

  for (const [path, name, content] of [
    ['/photo.png', 'Mine.png', PNG],
    ['/report.pdf?page=1', 'Mine.pdf', PDF],
  ] as const)
    test(`takes no cookies of the normal windows to a private one (${name})`, async ({ context }) => {
      const { worker, popup } = await openFile(context, path, true);
      await expect(popup.locator('#status')).toHaveText(`Saved ${name}`);
      expect(await savedFiles(worker)).toMatchObject([{ name, content }]);
      expect(forFiles()).toEqual([`${path.split('?')[0]} none`]);
      await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
    });

  for (const path of ['/refused.png', '/redirected.png'])
    test(`says that it failed if a private file needs them (${path})`, async ({ context }) => {
      const { worker, popup } = await openFile(context, path, true);
      await expect(popup.locator('#status')).toHaveText(en.errorSaveFailed.message);
      // Neither the page to log in, nor what only a normal window may see
      expect(await savedFiles(worker)).toEqual([]);
      for (const request of forFiles()) expect(request).toMatch(/ none$/);
      await expect.poll(async () => (await leftBehind(worker)).hiddenPages).toBe(0);
    });

  test('is left to the browser in a normal window', async ({ context }) => {
    const { worker, popup } = await openFile(context, '/refused.png', false);
    await expect(popup.locator('#status')).toHaveText('Saved Mine.png');
    expect(await savedFiles(worker)).toMatchObject([{ name: 'Mine.png', content: PNG }]);
    // Also from the preview
    for (const request of forFiles()) expect(request).toBe('/refused.png window=normal');
  });
});
