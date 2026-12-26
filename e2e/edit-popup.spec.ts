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
import {
  badge,
  clickMenu,
  editInPopup,
  frameIdOf,
  leftBehind,
  openRealPopup,
  popups,
  savedFiles,
  sourceOf,
  withoutPopup,
} from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const TITLE = 'How to keep web pages';
const CLEAN = { hiddenPages: 0, session: {} };
type InPopup = Awaited<ReturnType<typeof editInPopup>>;

/** What the popup shows. */
const shown = (inPopup: InPopup) =>
  inPopup(() => {
    const text = (id: string) => document.getElementById(id)?.textContent;
    return {
      title: document.querySelector<HTMLInputElement>('#title')?.value,
      message: text('previewMessage'),
      status: text('status'),
      first: text('simplifiedPreview'),
      isRead: !!document.querySelector('#fullPreview:enabled'),
      preview: document.querySelector<HTMLIFrameElement>('#preview')?.contentDocument?.body?.textContent,
    };
  });

const windows = (context: BrowserContext) =>
  context.pages().filter((page) => page.url().includes('/clipper.html'));

/** Nothing was kept or opened, or is on the button. */
async function expectNothing(context: BrowserContext, worker: Worker): Promise<void> {
  await expect.poll(() => popups(worker)).toEqual([]);
  await expect.poll(() => leftBehind(worker), { timeout: 15_000 }).toEqual(CLEAN);
  await expect.poll(() => badge(worker)).toEqual({ text: '', title: en.appLauncher.message });
  expect(windows(context)).toEqual([]);
}

async function openSite(context: BrowserContext, address: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(address);
  return page;
}

const select = (page: Page) =>
  page.evaluate(() => getSelection()!.selectAllChildren(document.getElementById('pick')!));

/** Never finishes loading. */
async function openLoading(context: BrowserContext, address: string): Promise<Page> {
  const page = await context.newPage();
  await page.route('**/slow.js', () => {});
  await page.route('**/loading.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<title>Loading</title><p>Text</p><script src="/slow.js"></script>',
    }),
  );
  await page.goto(address, { waitUntil: 'commit' });
  return page;
}

test.describe('"Edit and save…" opens the popup', () => {
  test('with the page and all actions, which save as always', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('tall.html'));
    const inPopup = await editInPopup(context, worker, page);
    await expect.poll(() => shown(inPopup)).toMatchObject({ title: 'Tall page', isRead: true, message: '' });
    // From here on, only the popup has it.
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
    await expect.poll(async () => (await badge(worker)).text).toBe('');
    expect(windows(context)).toEqual([]);
    const count = async () => (await savedFiles(worker)).length;
    await inPopup(() => {
      const tags = document.querySelector<HTMLInputElement>('#tags')!;
      tags.value = 'later';
      tags.dispatchEvent(new Event('input'));
      document.getElementById('saveWholePageAsHtml')!.click();
    });
    await expect.poll(count).toBe(1);
    await inPopup(() => document.getElementById('saveScreenshot')!.click());
    await expect.poll(count).toBe(2);
    await inPopup(() => document.getElementById('saveFullScreenshot')!.click());
    await expect.poll(count, { timeout: 15_000 }).toBe(3);
    await expect.poll(async () => (await shown(inPopup)).status).toContain('.png');
    const [html, visible, full] = await savedFiles(worker);
    expect(html!.name).toBe('Tall page [later].html');
    expect(html!.content.toString()).toContain(page.url());
    expect([visible, full].map((file) => file!.content.readUInt32BE(20))).toEqual([720, 2400]);
    await inPopup(() => document.getElementById('closePopup')!.click());
    await expect.poll(() => popups(worker)).toEqual([]);
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
  });

  test('with what is selected in a frame of another site', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    const elsewhere = site.url('elsewhere/selection.html').replace('127.0.0.1', 'localhost');
    await page.evaluate((src) => {
      const frame = document.createElement('iframe');
      frame.src = src;
      document.body.append(frame);
      // This is not what was clicked.
      getSelection()!.selectAllChildren(document.querySelector('p')!);
      return new Promise((resolve) => (frame.onload = resolve));
    }, elsewhere);
    const { tabId } = await sourceOf(worker, page);
    const frameId = await frameIdOf(worker, tabId, 'localhost');
    await page.frames()[1]!.evaluate(() =>
      getSelection()!.selectAllChildren(document.getElementById('pick')!),
    );
    const inPopup = await editInPopup(context, worker, page, { selectionText: 'Only this', frameId });
    await expect.poll(() => shown(inPopup)).toMatchObject({
      title: TITLE,
      first: en.modeSelection.message,
      preview: expect.stringContaining('The picked part'),
    });
    expect((await shown(inPopup)).preview).not.toContain('Choosing a format');
    await inPopup(() => document.getElementById('saveWholePageAsHtml')!.click());
    await expect.poll(async () => (await savedFiles(worker)).length).toBe(1);
    const [file] = await savedFiles(worker);
    expect(file!.name).toBe(`${TITLE}.html`);
    expect(file!.content.toString()).toContain('The picked part');
    expect(file!.content.toString()).not.toContain('Choosing a format');
  });

  test('without a selection that was not clicked, unlike the ordinary popup after that', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('selection.html'));
    await select(page);
    const fromMenu = await editInPopup(context, worker, page);
    await expect.poll(async () => (await shown(fromMenu)).isRead).toBe(true);
    expect((await shown(fromMenu)).first).toBe(en.modeSimplified.message);
    await fromMenu(() => window.close()).catch(() => {});
    await expect.poll(() => popups(worker)).toEqual([]);

    const ordinary = await openRealPopup(context, worker, page);
    expect(await popups(worker)).toEqual([expect.stringMatching(/\/popup\.html$/)]);
    await expect.poll(async () => (await shown(ordinary)).isRead).toBe(true);
    expect((await shown(ordinary)).first).toBe(en.modeSelection.message);
  });

  test('which is an ordinary one once it is loaded again', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('selection.html'));
    await select(page);
    const inPopup = await editInPopup(context, worker, page);
    await expect.poll(async () => (await shown(inPopup)).first).toBe(en.modeSimplified.message);
    await inPopup(() => location.reload()).catch(() => {});
    await expect.poll(async () => (await shown(inPopup)).first).toBe(en.modeSelection.message);
  });

  test('which goes along with its tab and keeps what was typed', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    const inPopup = await editInPopup(context, worker, page);
    await expect.poll(() => shown(inPopup)).toMatchObject({ title: TITLE, isRead: true });
    await inPopup(() => {
      const title = document.querySelector<HTMLInputElement>('#title')!;
      title.value = 'Mine';
      title.dispatchEvent(new Event('input'));
    });
    await page.goto(site.url('tall.html'));
    await inPopup(() => document.getElementById('saveScreenshot')!.click());
    // Nothing of the other page is saved before the popup shows it.
    await expect.poll(() => shown(inPopup)).toMatchObject({
      title: 'Mine',
      status: en.errorTabChanged.message,
      preview: expect.stringContaining('Band 12'),
    });
    expect(await savedFiles(worker)).toEqual([]);
    await inPopup(() => document.getElementById('saveScreenshot')!.click());
    await expect.poll(async () => (await savedFiles(worker))[0]?.name).toMatch(/^Mine \[.*\.png$/);
  });

  test('which says why a page cannot be read', async ({ context, worker }) => {
    const page = await openSite(context, 'chrome://version');
    const inPopup = await editInPopup(context, worker, page);
    await expect.poll(async () => (await shown(inPopup)).message).toBe(en.errorRestrictedPage.message);
    expect(windows(context)).toEqual([]);
  });

  test('while the page is still loading, as the button does', async ({ context, worker, site }) => {
    const page = await openLoading(context, site.url('loading.html'));
    const inPopup = await editInPopup(context, worker, page);
    await expect.poll(() => shown(inPopup)).toMatchObject({ title: 'Loading', isRead: false, message: '' });
    await inPopup(() => document.getElementById('saveAsBookmark')!.click());
    await expect.poll(async () => (await savedFiles(worker))[0]?.name).toBe('Loading.html');
  });

  test('also if the user wants to be asked, while other items still open a window', async ({ context, worker, site }) => {
    await worker.evaluate(() => chrome.storage.sync.set({ contextMenuAskFirst: true }));
    const page = await openSite(context, site.url('article.html'));
    const inPopup = await editInPopup(context, worker, page);
    await expect.poll(async () => (await shown(inPopup)).isRead).toBe(true);
    await inPopup(() => window.close()).catch(() => {});
    const opened = context.waitForEvent('page');
    await clickMenu(worker, page, 'page-html');
    await expect((await opened).locator('#saveConfirmed')).toBeVisible();
    expect(await popups(worker)).toEqual([]);
  });
});

test.describe('a popup that is closed', () => {
  test('while it loads leaves nothing, and no window opens', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('article.html'));
    for (const delay of [0, 0, 5, 10, 20, 40, 80]) {
      const inPopup = await editInPopup(context, worker, page);
      await page.waitForTimeout(delay);
      await inPopup(() => window.close()).catch(() => {});
      await expectNothing(context, worker);
    }
    // Long enough for a window that would open in its place
    await page.waitForTimeout(2_500);
    await expectNothing(context, worker);
  });

  test('while the page is read leaves nothing either', async ({ context, worker, site }) => {
    test.slow();
    const page = await openLoading(context, site.url('loading.html'));
    const inPopup = await editInPopup(context, worker, page);
    await expect.poll(async () => (await shown(inPopup)).title).toBe('Loading');
    await inPopup(() => window.close()).catch(() => {});
    // The button does not wait for the page.
    await expect.poll(async () => (await badge(worker)).text, { timeout: 2_000 }).toBe('');
    await page.waitForTimeout(6_000);
    await expectNothing(context, worker);
  });
});

test.describe('a window opens in place of the popup', () => {
  /** With the selection that was clicked. */
  async function expectWindow(
    context: BrowserContext,
    worker: Worker,
    page: Page | number,
    info: Omit<MenuClick, 'menuItemId'> = { selectionText: 'Only this' },
  ): Promise<void> {
    const opened = context.waitForEvent('page', (each) => each.url().includes('/clipper.html'));
    await clickMenu(worker, page, 'edit', info);
    const window = await opened;
    await expect(window.locator('#simplifiedPreview')).toHaveText(en.modeSelection.message);
    await expect(window.frameLocator('#preview').locator('body')).toContainText('The picked part');
    await expect.poll(() => badge(worker)).toEqual({ text: '', title: en.appLauncher.message });
    await expect.poll(() => leftBehind(worker)).toEqual(CLEAN);
    expect(await popups(worker)).toEqual([]);
    expect(windows(context)).toHaveLength(1);
  }

  test('if the browser cannot do that, as Chrome before 127', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('selection.html'));
    await select(page);
    await withoutPopup(worker);
    await expectWindow(context, worker, page);
  });

  test('if it refuses, as for a window without a toolbar', async ({ context, worker, site }) => {
    const opened = context.waitForEvent('page');
    await worker.evaluate((url) => chrome.windows.create({ url, type: 'popup' }), site.url('selection.html'));
    const page = await opened;
    await page.waitForSelector('#pick');
    await select(page);
    await expectWindow(context, worker, page);
  });

  test('if it only says that it did', async ({ context, worker, site }) => {
    const page = await openSite(context, site.url('selection.html'));
    await select(page);
    await worker.evaluate(() => {
      chrome.action.openPopup = async () => {};
    });
    await expectWindow(context, worker, page);
  });
});
