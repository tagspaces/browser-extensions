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

import { readFile } from 'node:fs/promises';
import { expect, type BrowserContext, type Page, type Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import type { MenuClick } from '../src/background/menu';
import type { CapturedPage, ClipRequest, ClipSource, JobResult } from '../src/shared/types';

// In functions that run in the extension
declare const chrome: typeof browser;

interface DownloadCall {
  options: { url: string; filename: string; saveAs?: boolean };
  id?: number;
}
type Recorder = typeof globalThis & { downloadCalls: DownloadCall[] };

/** Must run before the first save. The `worker` fixture has done it. */
export async function recordDownloads(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const calls: DownloadCall[] = ((globalThis as Recorder).downloadCalls = []);
    const download = chrome.downloads.download.bind(chrome.downloads);
    chrome.downloads.download = (async (options: DownloadCall['options']) => {
      const call: DownloadCall = { options };
      calls.push(call);
      return (call.id = await download(options));
    }) as typeof chrome.downloads.download;
  });
}

/**
 * Has the browser say whether the toolbar button is on the toolbar. A new extension is
 * not, and what fails is shown in a window then.
 */
export async function showButton(worker: Worker, isOnToolbar: boolean): Promise<void> {
  await worker.evaluate((shown) => {
    chrome.action.getUserSettings = async () => ({ isOnToolbar: shown });
  }, isOnToolbar);
}

/**
 * Every file saved so far, in order, under the name the extension asked for.
 * The file itself has another one, as Playwright renames downloads.
 */
export async function savedFiles(
  worker: Worker,
): Promise<{ name: string; saveAs?: boolean; content: Buffer }[]> {
  const files = await worker.evaluate(async () => {
    const { downloadCalls } = globalThis as Recorder;
    const started = downloadCalls.filter(({ id }) => id !== undefined);
    return Promise.all(
      started.map(async ({ id, options: { filename, saveAs } }) => {
        let [item] = await chrome.downloads.search({ id });
        // Before that, there is no file under this name.
        while (item!.state === 'in_progress') {
          await new Promise((resolve) => setTimeout(resolve, 20));
          [item] = await chrome.downloads.search({ id });
        }
        return { name: filename, saveAs, path: item!.filename };
      }),
    );
  });
  return Promise.all(
    files.map(async ({ path, ...file }) => ({ ...file, content: await readFile(path) })),
  );
}

/** Sends a job from an open page of the extension, as the popup does. */
export function sendJob(extensionPage: Page, request: ClipRequest): Promise<JobResult> {
  return extensionPage.evaluate(
    (job) => chrome.runtime.sendMessage({ target: 'background', type: 'run', request: job }),
    request,
  );
}

/** Puts a page into the workspace, as the popup does, and returns its ID there. */
export function holdPage(extensionPage: Page, page: CapturedPage): Promise<string> {
  return extensionPage.evaluate(async (captured) => {
    await chrome.runtime.sendMessage({ target: 'background', type: 'open-workspace' });
    const answer = await chrome.runtime.sendMessage({
      target: 'workspace',
      type: 'piece',
      call: crypto.randomUUID(),
      piece: 0,
      pieces: 1,
      text: JSON.stringify({ method: 'putPage', args: [captured] }),
    });
    return JSON.parse(answer.text).value;
  }, page);
}

/**
 * Lets the extension into private windows. That starts it again, so this comes first.
 * Returns its background.
 */
export async function allowPrivate(context: BrowserContext): Promise<Worker> {
  const [before] = context.serviceWorkers();
  const id = new URL((before ?? (await context.waitForEvent('serviceworker'))).url()).host;
  const page = await context.newPage();
  await page.goto('chrome://extensions');
  await page.evaluate(async (extensionId) => {
    const { developerPrivate } = chrome as unknown as {
      developerPrivate: Record<string, (options: object) => Promise<void>>;
    };
    await developerPrivate.updateProfileConfiguration!({ inDeveloperMode: true });
    await developerPrivate.updateExtensionConfiguration!({ extensionId, incognitoAccess: true });
  }, id);
  // It is not there at first.
  const address = `chrome-extension://${id}/options.html`;
  const isAllowed = () =>
    page
      .goto(address)
      .then(() => page.evaluate(() => chrome.extension.isAllowedIncognitoAccess()))
      .catch(() => false);
  while (!(await isAllowed())) await page.waitForTimeout(100);
  await page.evaluate(() =>
    chrome.runtime.sendMessage({ target: 'background', type: 'open-workspace' }),
  );
  await page.close();
  const worker = context.serviceWorkers().at(-1)!;
  await recordDownloads(worker);
  await showButton(worker, true);
  return worker;
}

/** The tab of a page, as the source of a job. No two tabs may have the same address. */
export async function sourceOf(worker: Worker, page: Page): Promise<ClipSource> {
  const tabs = await worker.evaluate(async (url) => {
    const all = await chrome.tabs.query({});
    return all.filter((tab) => tab.url === url).map(({ id, windowId }) => ({ id, windowId }));
  }, page.url());
  if (tabs.length !== 1) throw new Error(`${tabs.length} tabs show ${page.url()}`);
  return { tabId: tabs[0]!.id!, windowId: tabs[0]!.windowId };
}

/** Playwright doesn't show private tabs, so tests have their IDs instead. */
const tabIdOf = async (worker: Worker, page: Page | number) =>
  typeof page === 'number' ? page : (await sourceOf(worker, page)).tabId;

/**
 * Opens the popup for the tab of a page. It is in a window of its own, so that the tab
 * stays on screen, and is told which tab that is.
 */
export async function openPopup(
  context: BrowserContext,
  worker: Worker,
  page: Page | number,
): Promise<Page> {
  const tabId = await tabIdOf(worker, page);
  const opened = context.waitForEvent('page');
  await worker.evaluate(() =>
    chrome.windows.create({ url: 'about:blank', type: 'popup', width: 560, height: 700 }),
  );
  const popup = await opened;
  await popup.addInitScript((id) => {
    // Also runs in the preview.
    if (!chrome.tabs) return;
    chrome.tabs.query = (async () => [await chrome.tabs.get(id)]) as typeof chrome.tabs.query;
  }, tabId);
  await popup.goto(new URL('/popup.html', worker.url()).href);
  return popup;
}

/** Holds Enter for a while. Playwright reports each further `down` as a repeated one. */
export async function holdEnter(page: Page): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await page.keyboard.down('Enter');
    await page.waitForTimeout(25);
  }
  await page.keyboard.up('Enter');
}

/**
 * Opens the popup at the toolbar button, for the active tab. Playwright does not show it
 * as a page. Returns the function that runs code in there.
 */
export async function openRealPopup(context: BrowserContext, worker: Worker, page: Page) {
  await page.bringToFront();
  await worker.evaluate(() => chrome.action.openPopup());
  return attach(context, page, '/popup.html');
}

/**
 * Chooses "Edit and save…", which opens the popup at the toolbar button. Returns the
 * function that runs code in there, as soon as there is one.
 */
export async function editInPopup(
  context: BrowserContext,
  worker: Worker,
  tab: Page | number,
  info?: Omit<MenuClick, 'menuItemId'>,
) {
  if (typeof tab !== 'number') await tab.bringToFront();
  await clickMenu(worker, tab, 'edit', info);
  const page = typeof tab === 'number' ? context.pages()[0]! : tab;
  const session = await context.newCDPSession(page);
  for (;;) {
    const { targetInfos } = await session.send('Target.getTargets');
    const popup = targetInfos.find(({ url }) => url.includes('/popup.html?'));
    if (popup) return attach(context, page, popup.url);
    await page.waitForTimeout(5);
  }
}

/**
 * Presses a button that saves in the popup at the toolbar button. It ignores that while it is
 * busy, which it still is for a moment after a file is there. Playwright only waits for that
 * itself in the pages it shows.
 */
export async function pressIn(inPopup: InPopup, id: string): Promise<void> {
  const press = (name: string) => {
    const button = document.getElementById(name);
    if (button?.ariaDisabled !== 'false') return false;
    button.click();
    return true;
  };
  await expect.poll(() => inPopup(press, id)).toBe(true);
}

/** The addresses of the popups at the toolbar button. */
export function popups(worker: Worker): Promise<string[]> {
  return worker.evaluate(async () => {
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
    // Without the preview in it
    return contexts.filter(({ frameId }) => frameId === 0).map(({ documentUrl }) => documentUrl!);
  });
}

/** As in Chrome before 127, where a window opens in place of the popup. */
export async function withoutPopup(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    chrome.action.openPopup = undefined as never;
  });
}

/**
 * What is on the clipboard of the browser, by type. It has one of its own, as `openBrowser`
 * makes sure that it has no window. With a window, this would be the one of the computer.
 * `page` is of a website, and gets the permission to read it. The extension has none, and
 * can do without for writing.
 */
export async function clipboardOf(context: BrowserContext, page: Page) {
  await context.grantPermissions(['clipboard-read'], { origin: new URL(page.url()).origin });
  await page.bringToFront();
  return page.evaluate(async () => {
    const [item] = await navigator.clipboard.read();
    const texts = item!.types.map(async (type) => [type, await (await item!.getType(type)).text()]);
    return Object.fromEntries(await Promise.all(texts)) as Record<string, string>;
  });
}

/**
 * Returns the function that runs code in a part of the extension that Playwright does not
 * show, by the end of its address. `page` can be any open one. Its `click` presses something
 * in there with the mouse, as a user does, by its selector.
 */
export async function attach(context: BrowserContext, page: Page, address: string) {
  const session = await context.newCDPSession(page);
  const { targetInfos } = await session.send('Target.getTargets');
  const { targetId } = targetInfos.find(({ url }) => url.endsWith(address))!;
  const { sessionId } = await session.send('Target.attachToTarget', { targetId });
  let calls = 0;
  const send = <R>(method: string, params: object): Promise<R> =>
    new Promise((resolve, reject) => {
      const id = ++calls;
      session.on('Target.receivedMessageFromTarget', ({ message }) => {
        const answer = JSON.parse(message);
        if (answer.id !== id) return;
        if (answer.result?.exceptionDetails) reject(new Error(message));
        else resolve(answer.result);
      });
      const message = JSON.stringify({ id, method, params });
      session.send('Target.sendMessageToTarget', { sessionId, message }).catch(reject);
    });
  const run = async <T, A = undefined>(code: (arg: A) => T | Promise<T>, arg?: A): Promise<T> => {
    const expression = `(${code})(${JSON.stringify(arg)})`;
    const params = { expression, awaitPromise: true, returnByValue: true };
    return (await send<{ result: { value: T } } | undefined>('Runtime.evaluate', params))?.result
      .value as T;
  };
  const click = async (selector: string): Promise<void> => {
    const place = await run((which) => {
      const { x, y, width, height } = document.querySelector(which)!.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }, selector);
    for (const type of ['mousePressed', 'mouseReleased'])
      await send('Input.dispatchMouseEvent', { type, ...place, button: 'left', clickCount: 1 });
  };
  return Object.assign(run, { click });
}

/** Runs code in the popup at the toolbar button. */
export type InPopup = Awaited<ReturnType<typeof attach>>;

/**
 * Whether the hidden page is open, and what the extension keeps in session storage. The
 * code of the last error may stay there until the clipper is opened.
 */
export function leftBehind(worker: Worker): Promise<{ hiddenPages: number; session: object }> {
  return worker.evaluate(async () => {
    const session = await chrome.storage.session.get();
    delete session.lastError;
    const contexts = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
    return { hiddenPages: contexts.length, session };
  });
}

/** The ID of a frame, by a part of its address. */
export function frameIdOf(worker: Worker, tabId: number, address: string): Promise<number> {
  return worker.evaluate(
    async ([id, part]) => {
      const target = { tabId: id, allFrames: true };
      const results = await chrome.scripting.executeScript({ target, func: () => location.href });
      return results.find(({ result }) => result!.includes(part))!.frameId;
    },
    [tabId, address] as const,
  );
}

/**
 * Chooses an item of the right-click menu, as far as a test can: the browser's menu is
 * out of reach, and this grants no `activeTab`.
 */
export async function clickMenu(
  worker: Worker,
  page: Page | number,
  menuItemId: string,
  info: Omit<MenuClick, 'menuItemId'> = {},
): Promise<void> {
  const tabId = await tabIdOf(worker, page);
  await worker.evaluate(
    async ([id, click]) => {
      const { onClicked } = chrome.contextMenus as unknown as {
        onClicked: { dispatch(info: object, tab: object): void };
      };
      onClicked.dispatch(click, await chrome.tabs.get(id));
    },
    [tabId, { frameId: 0, menuItemId, ...info }] as const,
  );
}

/**
 * Stops the background as Chrome does when nothing happens, and starts it with a message.
 * Playwright doesn't show the new one. Returns the function that runs code in there.
 */
export async function restart(context: BrowserContext, extensionPage: Page) {
  await stopBackground(context, extensionPage);
  await extensionPage.evaluate(() =>
    chrome.runtime.sendMessage({ target: 'background', type: 'open-workspace' }),
  );
  const inBackground = await attach(context, extensionPage, '/background.js');
  // What was in its variables is gone.
  if (await inBackground(() => 'downloadCalls' in globalThis)) throw new Error('Not stopped');
  return inBackground;
}

export async function stopBackground(context: BrowserContext, extensionPage: Page): Promise<void> {
  const session = await context.newCDPSession(extensionPage);
  await session.send('ServiceWorker.enable');
  await session.send('ServiceWorker.stopAllWorkers');
}

/** What the toolbar button shows, asked from any part of the extension. */
export function badge(
  part: Pick<Worker, 'evaluate'>,
): Promise<{ text: string; title: string }> {
  return part.evaluate(async () => ({
    text: await chrome.action.getBadgeText({}),
    title: await chrome.action.getTitle({}),
  }));
}

/** For `addInitScript`: every text of the extension starts with a word too long for it. */
export function useLongWords(): void {
  // Also runs in pages and in the preview.
  if (typeof chrome === 'undefined' || !chrome.i18n) return;
  const getMessage = chrome.i18n.getMessage as (key: string) => string;
  chrome.i18n.getMessage = ((key: string) =>
    key.startsWith('@@')
      ? getMessage(key)
      : `Bildschirmfotokomprimierungsqualitätseinstellungen ${getMessage(key)}`) as typeof chrome.i18n.getMessage;
}

/** The texts that stick out of their box, which is one of `boxes`, or else the page. */
export function textsOutside(page: Page, boxes: string): Promise<string[]> {
  return page.evaluate((selector) => {
    const main = document.querySelector('main')!;
    const found: string[] = [];
    if (document.documentElement.scrollWidth > innerWidth) found.push('the page');
    const texts = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    while (texts.nextNode()) {
      range.selectNodeContents(texts.currentNode);
      const { left, right, width } = range.getBoundingClientRect();
      // Hidden, or the names in a closed list
      if (!width) continue;
      const box = texts.currentNode.parentElement!.closest(selector) ?? main;
      // The box can stick out as well.
      const isOutside = [box, main].some((each) => {
        const bounds = each.getBoundingClientRect();
        return left < bounds.left || right > bounds.right;
      });
      if (isOutside) found.push(texts.currentNode.textContent!);
    }
    return found;
  }, boxes);
}
