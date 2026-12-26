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

import type { browser } from 'wxt/browser';

// What runs in the page during a full-page capture. The browser sends these functions
// there as text, so they can't use anything outside.

/** What stays in the page between the steps, where its own scripts can't see it. */
export interface PageCapture {
  /** Returns where the page is then. */
  scrollTo(top: number): number;
  /**
   * Shows sticky elements in their place, and fixed ones only on the first screen.
   * Returns how many it changed.
   */
  arrange(screen: number): number;
  /** Where the page is now, or -1 if it was scrolled sideways. */
  position(): number;
  /** How often the user went back or forward within this document. */
  moves(): number;
  restore(): number;
}
declare global {
  var tagSpacesCapture: PageCapture | undefined;
}
// Every browser has it in the page under this name.
declare const chrome: typeof browser;

/** Null if the page knows nothing of a capture. */
export function takeStep(name: keyof PageCapture, argument: number) {
  const capture = globalThis.tagSpacesCapture;
  if (!capture) return null;
  const value = capture[name](argument);
  return { value, url: location.href, entries: history.length, moves: capture.moves() };
}

export function preparePage() {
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

  // Going back adds no history entry. Some pages make such an event themselves.
  let moves = 0;
  const countMove = (event: Event) => {
    if (event.isTrusted) moves++;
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
    moves: () => moves,
    restore() {
      if (globalThis.tagSpacesCapture !== capture) return 0;
      globalThis.tagSpacesCapture = undefined;
      removeEventListener('pagehide', capture.restore);
      removeEventListener('popstate', countMove, true);
      for (const changes of [animations, backdrops])
        for (const animation of changes.values()) animation.cancel();
      scrollTo({ left, top, behavior: 'instant' });
      return 0;
    },
  };
  globalThis.tagSpacesCapture = capture;
  // The user can come back to a page from the history.
  addEventListener('pagehide', capture.restore);
  addEventListener('popstate', countMove, true);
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
    moves,
    width: view.width || innerWidth,
    screen,
    height: Math.max(screen, ...scrolled.map((element) => element?.scrollHeight ?? 0)),
    dpr: devicePixelRatio,
    innerWidth,
  };
}
