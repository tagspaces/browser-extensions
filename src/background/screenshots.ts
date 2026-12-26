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

import { browser } from 'wxt/browser';
import { ClipError, type ClipSource } from '../shared/types';
import type { Workspace } from '../workspace/workspace';
import { classifyPageError } from './access';
import { preparePage, takeStep, type PageCapture } from './page-capture';
import { expectPage, isSamePage } from './page-reader';

// Chrome allows two captures per second, for all tabs together.
const SPACING = 600;
const QUOTA_RETRIES = 3;
const QUOTA_PAUSE = 1000;
// For a page to draw what was scrolled to, and to react to it
const SETTLE = 250;
// If the user scrolls meanwhile, that screen is captured again.
const SCREEN_RETRIES = 2;
// The browser hears of a new address a bit later than the page's own scripts.
const ADDRESS_RETRIES = 5;
const ADDRESS_PAUSE = 50;
// A page that is busy for ever never answers. Others must get their turn then.
const ANSWER_LIMIT = 30_000;
// Two and a half minutes of capturing
const MAX_SCREENS = 250;

const pause = (ms: number) =>
  ms > 0 ? new Promise<void>((resolve) => setTimeout(resolve, ms)) : undefined;

const queues = new Map<number | 'capture', Promise<void>>();

/** Does the work once everything asked for before in the same queue has ended. */
function inOrder<T>(queue: number | 'capture', work: () => Promise<T>): Promise<T> {
  const result = (queues.get(queue) ?? Promise.resolve()).then(work);
  const ended = result.then(
    () => {},
    () => {},
  );
  queues.set(queue, ended);
  void ended.then(() => {
    if (queues.get(queue) === ended) queues.delete(queue);
  });
  return result;
}

async function answerOf<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const tooLate = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new ClipError('captureFailed', new Error('The page does not answer'))),
      ANSWER_LIMIT,
    );
  });
  return Promise.race([work, tooLate]).finally(() => clearTimeout(timer));
}

// ------------------------------------------------------------------ the visible area

/**
 * What the tab shows, as a `data:` URL. The tab has to be the one on screen, and
 * to stay on the page it shows now. Waits for a full-page capture of the same tab,
 * which scrolls it.
 */
export async function captureVisible(
  { tabId }: ClipSource,
  options: { format: 'png' | 'jpeg'; quality?: number },
): Promise<string> {
  const { url = '' } = await browser.tabs.get(tabId).catch((error: unknown) => {
    throw new ClipError('tabChanged', error);
  });
  return inOrder(tabId, async () => {
    try {
      return await captureScreen(() => expectOnScreen(tabId, url), options);
    } catch (error) {
      throw await reasonFor(error, tabId, url);
    }
  });
}

/** If the tab went on, that is the reason for the failure. */
async function reasonFor(error: unknown, tabId: number, url: string): Promise<ClipError> {
  try {
    await expectPage(tabId, url);
  } catch (changed) {
    return changed as ClipError;
  }
  return new ClipError(await classifyPageError(url, error, 'captureFailed'), error);
}

let lastCapture = -Infinity;

/** `expectTab` fails if the tab must not be captured, and else gives its window. */
function captureScreen(
  expectTab: () => Promise<number>,
  options: { format: 'png' | 'jpeg'; quality?: number },
): Promise<string> {
  return inOrder('capture', async () => {
    for (let retries = QUOTA_RETRIES; ; retries--) {
      await pause(lastCapture + SPACING - performance.now());
      const windowId = await expectTab();
      lastCapture = performance.now();
      try {
        const picture = await answerOf(browser.tabs.captureVisibleTab(windowId, options));
        // The user may have gone to another tab or page just before.
        if ((await expectTab()) !== windowId) throw new ClipError('tabChanged');
        return picture;
      } catch (error) {
        const tooOften = String((error as Error).message).includes('CAPTURE_VISIBLE_TAB_CALLS');
        if (!tooOften || !retries) throw error;
        await pause(QUOTA_PAUSE);
      }
    }
  });
}

/** The window of the tab, if the tab is its active one and still shows that page. */
async function expectOnScreen(tabId: number, url: string): Promise<number> {
  const tab = await expectPage(tabId, url);
  if (!tab.active) throw new ClipError('tabChanged');
  return tab.windowId;
}

// -------------------------------------------------------------------- the whole page

/**
 * Scrolls through the page and hands each screen to the workspace. Returns the ID
 * of the stitch there. The tab has to show the page `url` at the start. From then on
 * the document counts, as some pages change their address while they are scrolled.
 * The page ends up as it was, whatever happens, and after a failure nothing stays in
 * the workspace.
 */
export function captureFullPage(
  { tabId }: ClipSource,
  workspace: Workspace,
  url: string,
): Promise<string> {
  return inOrder(tabId, async () => {
    let page: FollowedPage | undefined;
    let id: string | undefined;
    let port: ReturnType<typeof browser.tabs.connect> | undefined;
    try {
      await expectOnScreen(tabId, url);
      const size = await inPage(tabId, preparePage, []);
      if (size.type === 'application/pdf') throw new ClipError('restrictedPage');
      // The tab may have gone on just before.
      if (!isSamePage(size.url, url)) throw new ClipError('tabChanged');
      page = followPage(tabId, size);
      // If this background is stopped, the port closes and the page restores itself.
      port = browser.tabs.connect(tabId, { frameId: 0 });
      // Reading the error keeps the browser from logging it when the page goes away.
      port.onDisconnect.addListener(() => void browser.runtime.lastError);
      const { width, height, screen, dpr } = size;
      // The screen's height is rounded, and with some zoom levels it is a bit less. In
      // Firefox, only the first picture shows for sure whether this is one of them.
      const isExact = Number.isInteger(dpr) && import.meta.env.BROWSER !== 'firefox';
      const distance = screen - (isExact ? 0 : 1);
      if (1 + Math.ceil((height - screen) / distance) > MAX_SCREENS)
        throw new ClipError('tooLarge');
      await captureScreens(page, { height, screen, distance }, async (picture, y) => {
        id ??= await workspace.beginStitch({ width, height, dpr: ratioOf(picture, size) });
        await workspace.addTile(id, picture, y);
      });
      return id!;
    } catch (error) {
      if (id) await workspace.release(id).catch(() => {});
      throw await (page ? page.reasonFor(error) : reasonFor(error, tabId, url));
    } finally {
      // Fails if the page is gone, and with it what there was to restore.
      await inPage(tabId, takeStep, ['restore', 0]).catch(() => {});
      port?.disconnect();
    }
  });
}

/**
 * How many pixels of a picture make a CSS pixel. To protect its users from being recognized
 * (`privacy.resistFingerprinting`), Firefox tells pages a false number. The width of a picture
 * shows the true one, up to rounding: in Firefox, it is 60 divided by a whole number.
 */
function ratioOf(picture: string, page: { dpr: number; innerWidth: number }): number {
  if (import.meta.env.BROWSER !== 'firefox') return page.dpr;
  // A PNG has its width in the bytes 16 to 19.
  const start = picture.indexOf(',') + 1;
  const bytes = atob(picture.slice(start, start + 28));
  const width = [16, 17, 18, 19].reduce((sum, at) => sum * 256 + bytes.charCodeAt(at), 0);
  return 60 / Math.round((60 * page.innerWidth) / width);
}

type FollowedPage = ReturnType<typeof followPage>;

/** A page during its capture, whatever address it gives itself. */
function followPage(tabId: number, start: { url: string; entries: number; moves: number }) {
  let { url: address, entries, moves } = start;

  const step = async (name: keyof PageCapture, value = 0): Promise<number> => {
    const taken = await inPage(tabId, takeStep, [name, value]);
    // The document is another one.
    if (!taken) throw new ClipError('tabChanged');
    // Or a script shows another page in it, after a click or after going back. An entry
    // alone can also come from a frame, such as an ad, and an address alone from scrolling.
    const wentOn = taken.entries !== entries || taken.moves !== moves;
    if (wentOn && !isSamePage(taken.url, address)) throw new ClipError('tabChanged');
    ({ url: address, entries, moves } = taken);
    return taken.value;
  };

  return {
    step,
    /** The window of the tab, if the tab is its active one and still shows the page. */
    async expectOnScreen(): Promise<number> {
      for (let retries = ADDRESS_RETRIES; ; retries--) {
        await step('position');
        const tab = await browser.tabs.get(tabId);
        if (!tab.active) throw new ClipError('tabChanged');
        if (isSamePage(tab.url, address)) return tab.windowId;
        if (!retries) throw new ClipError('tabChanged');
        await pause(ADDRESS_PAUSE);
      }
    },
    async reasonFor(error: unknown): Promise<ClipError> {
      try {
        const tab = await browser.tabs.get(tabId);
        // Asked only then, as a page that is busy would not answer again.
        if (!isSamePage(tab.url, address)) await step('position');
      } catch (gone) {
        return new ClipError('tabChanged', gone);
      }
      return new ClipError(await classifyPageError(address, error, 'captureFailed'), error);
    },
  };
}

async function captureScreens(
  page: FollowedPage,
  { height, screen, distance }: { height: number; screen: number; distance: number },
  add: (picture: string, y: number) => Promise<void>,
): Promise<void> {
  // A screen may be this much too far down, as they overlap by as much.
  const slack = screen - distance;
  // Where the next screen has to be at the latest, or rows would be missing
  let top = 0;
  let asked = 0;
  let reached = -1;
  let retries = SCREEN_RETRIES;
  // Rounding can make it one more than expected.
  for (let count = 0; count <= MAX_SCREENS; ) {
    const landed = await page.step('scrollTo', asked);
    // The page has become shorter, or can't be scrolled.
    if (landed <= reached && asked === top) return;
    await pause(SETTLE);
    if (await page.step('arrange', count)) await pause(SETTLE);
    // The page may have corrected it. Further up is fine, as the screens overlap then.
    const y = await page.step('position');
    if (y > reached && y <= top + slack) {
      const picture = await captureScreen(page.expectOnScreen, { format: 'png' });
      // The user may have scrolled while it waited for its turn.
      if ((await page.step('position')) === y) {
        await add(picture, y);
        if (y + screen >= height) return;
        reached = y;
        asked = top = y + distance;
        retries = SCREEN_RETRIES;
        count++;
        continue;
      }
    }
    if (!retries--) break;
    if (y <= top + slack) continue;
    // Too far down, so it is asked for less, by as much as it went too far. A page that
    // goes to the nearest line may go to the same one again, and then for much less.
    const less = asked === top ? top - (y - top) : (reached + top) / 2;
    // Further than a screen, it was rather the user.
    if (less > reached) asked = less;
  }
  throw new ClipError('captureFailed', new Error('The page does not hold still'));
}

async function inPage<A extends unknown[], T>(
  tabId: number,
  func: (...args: A) => T,
  args: A,
): Promise<T> {
  const [injected] = await answerOf(
    browser.scripting.executeScript({ target: { tabId }, func, args }),
  );
  if (!injected) throw new Error('The page returned nothing');
  return injected.result as T;
}
