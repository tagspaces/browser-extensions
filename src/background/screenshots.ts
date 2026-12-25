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
import { expectPage } from './page-reader';

// Chrome allows two captures per second, for all tabs together.
const SPACING = 600;
const QUOTA_RETRIES = 3;
const QUOTA_PAUSE = 1000;
// For a page to draw what was scrolled to, and to react to it
const SETTLE = 250;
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
export function captureVisible(
  { tabId }: ClipSource,
  options: { format: 'png' | 'jpeg'; quality?: number },
): Promise<string> {
  return capturePage(tabId, (url) => captureScreen(tabId, url, options));
}

/** Captures the page that the tab shows now, in turn, and finds the reason for a failure. */
async function capturePage<T>(tabId: number, capture: (url: string) => Promise<T>): Promise<T> {
  const { url = '' } = await browser.tabs.get(tabId).catch((error: unknown) => {
    throw new ClipError('tabChanged', error);
  });
  return inOrder(tabId, async () => {
    try {
      return await capture(url);
    } catch (error) {
      // If the tab went on, that is the reason.
      await expectPage(tabId, url);
      throw new ClipError(await classifyPageError(url, error, 'captureFailed'), error);
    }
  });
}

let lastCapture = -Infinity;

function captureScreen(
  tabId: number,
  url: string,
  options: { format: 'png' | 'jpeg'; quality?: number },
): Promise<string> {
  return inOrder('capture', async () => {
    for (let retries = QUOTA_RETRIES; ; retries--) {
      await pause(lastCapture + SPACING - performance.now());
      const windowId = await expectOnScreen(tabId, url);
      lastCapture = performance.now();
      try {
        const picture = await answerOf(browser.tabs.captureVisibleTab(windowId, options));
        // The user may have gone to another tab or page just before.
        if ((await expectOnScreen(tabId, url)) !== windowId) throw new ClipError('tabChanged');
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
 * of the stitch there. The page ends up as it was, whatever happens, and after a
 * failure nothing stays in the workspace.
 */
export function captureFullPage({ tabId }: ClipSource, workspace: Workspace): Promise<string> {
  return capturePage(tabId, async (url) => {
    await expectOnScreen(tabId, url);
    let id: string | undefined;
    let port: ReturnType<typeof browser.tabs.connect> | undefined;
    try {
      const size = await inPage(tabId, preparePage, []);
      if (size.type === 'application/pdf') throw new ClipError('restrictedPage');
      // If this background is stopped, the port closes and the page restores itself.
      port = browser.tabs.connect(tabId, { frameId: 0 });
      // Reading the error keeps the browser from logging it when the page goes away.
      port.onDisconnect.addListener(() => void browser.runtime.lastError);
      const { width, height, screen, dpr } = size;
      if (height / screen > MAX_SCREENS) throw new ClipError('tooLarge');
      id = await workspace.beginStitch({ width, height, dpr });
      await captureScreens({ tabId, url, height, screen, dpr }, (picture, y) =>
        workspace.addTile(id!, picture, y),
      );
      return id;
    } catch (error) {
      if (id) await workspace.release(id).catch(() => {});
      throw error;
    } finally {
      // Fails if the page is gone, and with it what there was to restore.
      await inPage(tabId, takeStep, ['restore', 0]).catch(() => {});
      port?.disconnect();
    }
  });
}

async function captureScreens(
  page: { tabId: number; url: string; height: number; screen: number; dpr: number },
  add: (picture: string, y: number) => Promise<void>,
): Promise<void> {
  const { tabId, url, height, screen, dpr } = page;
  const step = async (name: keyof PageCapture, value = 0) => {
    const result = await inPage(tabId, takeStep, [name, value]);
    // The page was loaded again.
    if (result === null) throw new ClipError('tabChanged');
    return result;
  };
  // The screen's height is rounded, and with some zoom levels it is a bit less.
  const distance = screen - (Number.isInteger(dpr) ? 0 : 1);
  let top = 0;
  let reached = -1;
  for (let count = 0; count < MAX_SCREENS; count++) {
    await step('scrollTo', top);
    await pause(SETTLE);
    if (await step('arrange', count)) await pause(SETTLE);
    // The page has become shorter, or can't be scrolled.
    if ((await step('position')) <= reached) return;
    const picture = await captureScreen(tabId, url, { format: 'png' });
    // It may have moved while waiting for the turn.
    reached = await step('position');
    await add(picture, reached);
    if (reached + screen >= height) return;
    top = reached + distance;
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
  scrollTo(top: number): number;
  /** Shows sticky elements in their place, and fixed ones only on the first screen. */
  arrange(screen: number): number;
  position(): number;
  restore(): number;
}
declare global {
  var tagSpacesCapture: PageCapture | undefined;
}
// Every browser has it in the page under this name.
declare const chrome: typeof browser;

/** Null if the page knows nothing of a capture. */
function takeStep(name: keyof PageCapture, value: number): number | null {
  return globalThis.tagSpacesCapture?.[name](value) ?? null;
}

function preparePage() {
  // Left from a background that was stopped
  globalThis.tagSpacesCapture?.restore();

  const root = document.scrollingElement ?? document.documentElement;
  const [left, top] = [scrollX, scrollY];
  // An animation overrides the page's styles, but is not part of the document. So a
  // copy saved meanwhile does not have it, and the page starts no transition.
  const animations = new Map<Element, Animation>();
  const override = (element: Element, change: PropertyIndexedKeyframes) => {
    const animation = element.animate(change, 1e8);
    animation.pause();
    animations.set(element, animation);
  };

  const capture: PageCapture = {
    scrollTo(y) {
      // The page may have asked for smooth scrolling.
      scrollTo({ left: 0, top: y, behavior: 'instant' });
      return y;
    },
    arrange(screen) {
      const before = animations.size;
      for (const element of document.querySelectorAll('*')) {
        if (animations.has(element)) continue;
        const { position } = getComputedStyle(element);
        if (position === 'sticky')
          override(element, { position: ['relative', 'relative'], inset: ['auto', 'auto'] });
        // Not by `opacity`: Chrome 145 goes on showing an element that was just fading in.
        // Nor by `visibility`, which would take the focus away.
        else if (position === 'fixed' && screen > 0)
          override(element, { clipPath: ['inset(100%)', 'inset(100%)'] });
      }
      return animations.size - before;
    },
    position: () => scrollY,
    restore() {
      if (globalThis.tagSpacesCapture !== capture) return 0;
      globalThis.tagSpacesCapture = undefined;
      removeEventListener('pagehide', capture.restore);
      for (const animation of animations.values()) animation.cancel();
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

  const screen = root.clientHeight || innerHeight;
  return {
    type: document.contentType,
    // Without scroll bars
    width: root.clientWidth || innerWidth,
    screen,
    height: Math.max(root.scrollHeight, screen),
    dpr: devicePixelRatio,
  };
}
