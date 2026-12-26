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
import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { expect, test } from './fixture';
import { allowPrivate, clickMenu, openPopup } from './helpers';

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

    test('is shown in a window', async ({ context }) => {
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
