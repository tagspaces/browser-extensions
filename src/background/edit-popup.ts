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

// The popup at the toolbar button, which "Edit and save…" opens. If the browser can't open
// it, a window takes its place.
import { discardContent } from '#workspace-host';
import { browser } from 'wxt/browser';
import { CLICK, isOwnMessage, type ClickAnswer } from '../shared/messages';
import type { ClipRequest, ClipSource, JobResult } from '../shared/types';
import { contentOf, openInstead, prepareEdit, type PendingClip } from './clipper-window';

const POPUP = 'popup.html';
const CHECK_EVERY = 50;
/** How long a browser may take to open a popup after it said that it did. */
const OPENS_WITHIN = 1_000;
/** After that, nobody gets to know any more what was clicked. */
const LIFETIME = 5_000;
/** How long a page may take to say whether it is in full screen. */
const ANSWERS_WITHIN = 500;

/** A click for which a popup is to open. */
interface Click {
  request: ClipRequest;
  prepared: Promise<PendingClip>;
  /** Whether its window can show the popup at all, as it was at the click. */
  hasRoom: Promise<boolean>;
  /** The popup has asked for it. */
  asked: boolean;
  /** A window opens in place of the popup. */
  inWindow: boolean;
  /** Settles when the popup has everything, or was closed. */
  done: Promise<void>;
  end(): void;
}

/**
 * By the token in the address of the popup. Only the popup of that click has one, so one
 * that the user opens never shows what an earlier click was for.
 */
const clicks = new Map<string, Click>();

type Port = ReturnType<typeof browser.runtime.connect>;

/**
 * Opens the popup for what was clicked, or else a window. Never rejects. As with
 * `openInstead`, the result is only about that. Has to be called right in the click: after
 * anything else is awaited, Firefox does not open the popup any more.
 */
export async function editClicked(request: ClipRequest): Promise<JobResult> {
  const { source } = request;
  const token = crypto.randomUUID();
  const opening = openPopup(source, token);
  // Read once, whoever shows it.
  const prepared = prepareEdit(request);
  // Whoever shows it says why there is nothing.
  prepared.catch(() => {});
  let end = () => {};
  const done = new Promise<void>((resolve) => (end = resolve));
  const click: Click = {
    request,
    prepared,
    hasRoom: hasRoom(source),
    asked: false,
    inWindow: false,
    done,
    end,
  };
  clicks.set(token, click);

  const outcome = await watch(click, token, opening);
  // From now on, the button opens an ordinary popup again. The tab may be gone.
  browser.action.setPopup({ tabId: source.tabId, popup: POPUP }).catch(() => {});
  if (outcome === 'refused' || !(await click.hasRoom)) {
    click.inWindow = true;
    // Until then, a popup that comes late is told to close.
    setTimeout(() => clicks.delete(token), LIFETIME);
    return openInstead(request, 'edit', prepared);
  }
  if (outcome === 'open') await click.done;
  clicks.delete(token);
  void free(prepared);
  return { ok: false, error: 'cancelled' };
}

/** Frees what the popup has not fetched. */
async function free(prepared: Promise<PendingClip>): Promise<void> {
  const pending = await prepared.catch(() => undefined);
  if (pending) await discardContent(contentOf(pending)).catch(logFailure);
}

/** What the browser says, as soon as it says anything. */
interface Opening {
  answer?: 'opened' | 'closed' | 'refused';
}

function openPopup({ tabId, windowId }: ClipSource, token: string): Opening {
  const opening: Opening = {};
  // Missing in Chrome before 127
  if (!browser.action.openPopup) return { answer: 'refused' };
  browser.action.setPopup({ tabId, popup: `${POPUP}?${token}` }).catch(logFailure);
  let hasBegun = false;
  const refuse = (error: unknown) => {
    // A window opens then, so nothing is wrong.
    console.info('The browser did not open the popup, or it was closed at once', error);
    opening.answer = hasBegun ? 'closed' : 'refused';
  };
  try {
    browser.action.openPopup({ windowId }).then(() => (opening.answer = 'opened'), refuse);
  } catch (error) {
    refuse(error);
  }
  // Chrome refuses at once, so before it answers this. Later on, it only says that a popup
  // was closed before it had loaded.
  if (import.meta.env.BROWSER === 'chrome')
    browser.action.getPopup({ tabId }).then(() => (hasBegun = true), logFailure);
  return opening;
}

/** What became of the popup. */
async function watch(
  click: Click,
  token: string,
  opening: Opening,
): Promise<'open' | 'closed' | 'refused'> {
  let seen = false;
  const start = Date.now();
  let openedAt: number | undefined;
  while (Date.now() < start + LIFETIME) {
    if (click.asked) return 'open';
    if (opening.answer === 'refused' || opening.answer === 'closed') return opening.answer;
    const isThere = await isOpen(token);
    // It may have asked meanwhile, and be closed again.
    if (click.asked) return 'open';
    if (seen && !isThere) return 'closed';
    seen ||= isThere;
    if (opening.answer === 'opened') {
      if (!(await click.hasRoom)) return 'refused';
      openedAt ??= Date.now();
      // Chrome says so once the popup has loaded. That would have asked by now, so there is
      // none. Firefox says so earlier: there, the user was quick to close it.
      if (!seen && Date.now() > openedAt + OPENS_WITHIN)
        return import.meta.env.BROWSER === 'firefox' ? 'closed' : 'refused';
    }
    await new Promise((resolve) => setTimeout(resolve, CHECK_EVERY));
  }
  // During the last wait
  if (click.asked) return 'open';
  return seen ? 'closed' : 'refused';
}

async function isOpen(token: string): Promise<boolean> {
  try {
    const popups = await browser.runtime.getContexts({ contextTypes: ['POPUP'] });
    return popups.some(({ documentUrl }) => documentUrl?.endsWith(token));
  } catch {
    return false; // Safari may not be able to say.
  }
}

/**
 * In a window without a toolbar, and over a page in full screen, Firefox opens the popup and
 * closes it at once, but says that it is open. Chrome refuses in a window without a toolbar.
 * What it does over a page in full screen was not seen yet.
 */
async function hasRoom({ tabId, windowId }: ClipSource): Promise<boolean> {
  if (import.meta.env.BROWSER !== 'firefox') return true;
  const { type, state } = await browser.windows
    .get(windowId)
    .catch(() => ({ type: 'normal', state: 'normal' }));
  if (type !== 'normal') return false;
  // It is the same if the user has put the window in full screen, but that has room.
  return state !== 'fullscreen' || !(await isInFullScreen(tabId));
}

/** Also true if the page can't say. A window opens then, which is better than nothing. */
async function isInFullScreen(tabId: number): Promise<boolean> {
  const answer = browser.scripting
    .executeScript({
      target: { tabId },
      // Not only once it has loaded
      injectImmediately: true,
      func: () => document.fullscreenElement !== null,
    })
    .then(
      ([page]) => page?.result !== false,
      () => true,
    );
  const noAnswer = new Promise<boolean>((resolve) =>
    setTimeout(() => resolve(true), ANSWERS_WITHIN),
  );
  return Promise.race([answer, noAnswer]);
}

/** Has to be called when the background starts. Tells popups what they were opened for. */
export function answerPopups(): void {
  browser.runtime.onConnect.addListener((port) => {
    if (!port.name.startsWith(CLICK) || !isOwnMessage(port.sender ?? {})) return;
    void answer(port, clicks.get(port.name.slice(CLICK.length)));
  });
}

async function answer(port: Port, click: Click | undefined): Promise<void> {
  // Loaded again, or from before the background was stopped. It is an ordinary one then.
  if (!click || click.asked) return port.disconnect();
  const send = (message: ClickAnswer) => {
    try {
      port.postMessage(message);
    } catch {
      // It is closed.
    }
  };
  click.asked = true;
  port.onDisconnect.addListener(() => click.end());
  if (click.inWindow || !(await click.hasRoom)) return send({ type: 'close' });
  send({ type: 'clicked', request: click.request });
  // If the page can't be read, the popup finds out why.
  send({ type: 'read', pending: await click.prepared.catch(() => undefined) });
}

function logFailure(error: unknown): void {
  console.warn('The popup for a click could not be prepared or freed', error);
}
