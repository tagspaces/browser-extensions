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
      // The screen's height is rounded, and with some zoom levels it is a bit less.
      const distance = screen - (Number.isInteger(dpr) ? 0 : 1);
      if (1 + Math.ceil((height - screen) / distance) > MAX_SCREENS)
        throw new ClipError('tooLarge');
      id = await workspace.beginStitch({ width, height, dpr });
      await captureScreens(page, { height, screen, distance }, (picture, y) =>
        workspace.addTile(id!, picture, y),
      );
      return id;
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

type FollowedPage = ReturnType<typeof followPage>;

/** A page during its capture, whatever address it gives itself. */
function followPage(tabId: number, { url, entries }: { url: string; entries: number }) {
  let address = url;

  const step = async (name: keyof PageCapture, value = 0): Promise<number> => {
    const taken = await inPage(tabId, takeStep, [name, value]);
    // The document is another one.
    if (!taken) throw new ClipError('tabChanged');
    // Or a script shows another page in it, which the user can leave with Back.
    if (taken.entries > entries) throw new ClipError('tabChanged');
    address = taken.url;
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
  let top = 0;
  let reached = -1;
  let retries = SCREEN_RETRIES;
  // Rounding can make it one more than expected.
  for (let count = 0; count <= MAX_SCREENS; ) {
    const y = await page.step('scrollTo', top);
    // The page has become shorter, or can't be scrolled.
    if (y <= reached) return;
    const holds = async () => Math.abs((await page.step('position')) - y) < 1;
    await pause(SETTLE);
    if (await page.step('arrange', count)) await pause(SETTLE);
    // Further down than asked for, rows would be missing.
    if (y <= top + 1 && (await holds())) {
      const picture = await captureScreen(page.expectOnScreen, { format: 'png' });
      // The user may have scrolled while it waited for its turn.
      if (await holds()) {
        await add(picture, y);
        if (y + screen >= height) return;
        reached = y;
        top = y + distance;
        retries = SCREEN_RETRIES;
        count++;
        continue;
      }
    }
    if (!retries--) break;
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

// The functions below run in the page. The browser sends them there as text, so
// they can't use anything outside.

/** What stays in the page between the steps, where its own scripts can't see it. */
interface PageCapture {
  /** Returns where the page is then. */
  scrollTo(top: number): number;
  /**
   * Shows sticky elements in their place, and fixed ones only on the first screen.
   * Returns how many it changed.
   */
  arrange(screen: number): number;
  /** Where the page is now, or -1 if it was scrolled sideways. */
  position(): number;
  restore(): number;
}
declare global {
  var tagSpacesCapture: PageCapture | undefined;
}
// Every browser has it in the page under this name.
declare const chrome: typeof browser;

/** Null if the page knows nothing of a capture. */
function takeStep(name: keyof PageCapture, value: number) {
  const capture = globalThis.tagSpacesCapture;
  if (!capture) return null;
  return { value: capture[name](value), url: location.href, entries: history.length };
}

function preparePage() {
  // Left from a background that was stopped
  globalThis.tagSpacesCapture?.restore();

  const { documentElement, body, scrollingElement } = document;
  const [left, top] = [scrollX, scrollY];
  let x = 0;
  // An animation overrides the page's styles, but is not part of the document. So a
  // copy saved meanwhile does not have it, and the page starts no transition.
  const animations = new Map<Element, Animation>();
  const backdrops = new Map<Element, Animation>();
  const override = (element: Element, change: PropertyIndexedKeyframes, pseudoElement?: string) => {
    const animation = element.animate(change, { duration: 1e8, pseudoElement });
    animation.pause();
    (pseudoElement ? backdrops : animations).set(element, animation);
  };
  // Not by `opacity`: Chrome 145 goes on showing an element that was just fading in.
  // Nor by `visibility`, which would take the focus away.
  const hidden = { clipPath: ['inset(100%)', 'inset(100%)'] };

  const scrolls = (element: Element) => {
    const { overflowX, overflowY } = getComputedStyle(element);
    return /auto|scroll|hidden/.test(`${overflowX} ${overflowY}`);
  };
  /** Whether it sticks to something inside the page, which the capture does not scroll. */
  const sticksInside = (element: Element) => {
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (parent === documentElement) return false;
      // The window takes over what body has, unless html has something itself.
      if (scrolls(parent) && (parent !== body || scrolls(documentElement))) return true;
    }
    return false;
  };

  const capture: PageCapture = {
    scrollTo(y) {
      // The page may have asked for smooth scrolling.
      scrollTo({ left: 0, top: y, behavior: 'instant' });
      x = scrollX;
      return scrollY;
    },
    arrange(screen) {
      const before = animations.size + backdrops.size;
      for (const element of document.querySelectorAll('*')) {
        if (animations.has(element)) continue;
        const { position } = getComputedStyle(element);
        if (position === 'sticky' && !sticksInside(element))
          override(element, { position: ['relative', 'relative'], inset: ['auto', 'auto'] });
        else if (position === 'fixed' && screen > 0) override(element, hidden);
      }
      if (screen > 0)
        try {
          // What dims the page behind a dialog. It is not an element.
          for (const element of document.querySelectorAll(':is(:modal, :popover-open)'))
            if (!backdrops.has(element)) override(element, hidden, '::backdrop');
        } catch {
          // Not every browser can. Then each screen is dimmed.
        }
      return animations.size + backdrops.size - before;
    },
    position: () => (scrollX === x ? scrollY : -1),
    restore() {
      if (globalThis.tagSpacesCapture !== capture) return 0;
      globalThis.tagSpacesCapture = undefined;
      removeEventListener('pagehide', capture.restore);
      for (const changes of [animations, backdrops])
        for (const animation of changes.values()) animation.cancel();
      scrollTo({ left, top, behavior: 'instant' });
      return 0;
    },
  };
  globalThis.tagSpacesCapture = capture;
  // The user can come back to a page from the history.
  addEventListener('pagehide', capture.restore);
  const connected = (port: { onDisconnect: { addListener(end: () => void): void } }) => {
    chrome.runtime.onConnect.removeListener(connected);
    port.onDisconnect.addListener(() => void capture.restore());
  };
  chrome.runtime.onConnect.addListener(connected);

  // Else the browser moves on to the next section, and leaves out what is between.
  const { scrollSnapType } = getComputedStyle(documentElement);
  if (scrollSnapType && scrollSnapType !== 'none')
    override(documentElement, { scrollSnapType: ['none', 'none'] });

  // Without scroll bars. There is no scrolling element without a doctype if both html
  // and body have an overflow, and then the size of html is that of the whole page.
  const view = scrollingElement
    ? { width: scrollingElement.clientWidth, height: scrollingElement.clientHeight }
    : {
        width: Math.floor(visualViewport!.width * visualViewport!.scale),
        height: Math.floor(visualViewport!.height * visualViewport!.scale),
      };
  const screen = view.height || innerHeight;
  const scrolled = scrollingElement ? [scrollingElement] : [documentElement, body];
  return {
    type: document.contentType,
    url: location.href,
    entries: history.length,
    width: view.width || innerWidth,
    screen,
    height: Math.max(screen, ...scrolled.map((element) => element?.scrollHeight ?? 0)),
    dpr: devicePixelRatio,
  };
}
