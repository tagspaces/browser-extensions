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

// The window for title and tags, which menu items open instead of saving right away. For
// "Edit and save…", it is only there if the popup can't be opened: see edit-popup.ts.
import { discardContent } from '#workspace-host';
import { browser } from 'wxt/browser';
import { detailOf } from '../shared/reasons';
import {
  ClipError,
  type ClipErrorCode,
  type ClipRequest,
  type ClipSource,
  type JobResult,
} from '../shared/types';
import { inTime, NAME_TIMEOUT, type Job } from './actions';
import { failed, withJob, type JobParts } from './jobs';
import { readClicked } from './page-reader';
import { captureForWindow, withPicture } from './window-capture';

/**
 * What a window was opened for. What it shows and saves is in the workspace, under the IDs
 * in here, until the window has asked for it.
 */
export interface PendingClip {
  /** All that can be done with a page, or only what the request says. */
  mode: 'edit' | 'confirm';
  /** Without `captured`, the window has to read the page itself. */
  request?: ClipRequest;
  /** The ID of the page to show, if a file is saved. */
  page?: string;
  source: ClipSource;
  /** Why something could not be saved, as in a `Failure`. The window only says so. */
  error?: ClipErrorCode;
  detail?: string;
}

interface Stored {
  pending: PendingClip;
  since: number;
}

const SIZE = { width: 580, height: 760 };
const REASON_SIZE = { width: 580, height: 240 };
/** Where the browser keeps pending clips while the background is stopped, by their token. */
const PENDING = 'clipper:';
/** Where it keeps which window shows a reason. */
const REASON = 'reasonWindow';
// The content is given up after 5 minutes. Then the rest is of no use either.
const LIFETIME = 5 * 60_000;

/** What windows were opened for, by their ID, to free it if they are closed. */
const opened = new Map<number, { token: string; ids: string[] }>();

/** The IDs of what the workspace holds for it. */
export const contentOf = ({ request, page }: PendingClip) =>
  [request?.captured?.id, page].filter((id) => id !== undefined);

// ------------------------------------------------------------------------- the window

/** Opens a window for it. If that fails, nothing of it is left. */
export async function openClipper(pending: PendingClip): Promise<void> {
  const token = crypto.randomUUID();
  const ids = contentOf(pending);
  try {
    await browser.storage.session.set({ [PENDING + token]: { pending, since: Date.now() } });
    // The address may end up in the history.
    const url = browser.runtime.getURL(`/clipper.html?${token}` as '/clipper.html');
    if (pending.error && (await reuseReasonWindow(url, token))) return;
    const window = await browser.windows.create({
      url,
      type: 'popup',
      ...(pending.error ? REASON_SIZE : SIZE),
      // Chrome has no pages of extensions in private windows.
      ...(pending.source.incognito && import.meta.env.BROWSER === 'firefox' && { incognito: true }),
    });
    if (window?.id === undefined) return;
    opened.set(window.id, { token, ids });
    if (pending.error)
      await browser.storage.session.set({
        [REASON]: { windowId: window.id, tabId: window.tabs?.[0]?.id, token },
      });
    // It may have been closed before the browser said that it is open.
    const { id } = window;
    await browser.windows.get(id).catch(() => cleanUpAfter(id));
  } catch (error) {
    await forget(token, ids);
    throw new ClipError('saveFailed', error, detailOf(error));
  }
}

/** One window is enough for all reasons. The last one counts. */
async function reuseReasonWindow(url: string, token: string): Promise<boolean> {
  const { [REASON]: known } = await browser.storage.session.get(REASON);
  if (!known) return false;
  const shown = known as { windowId: number; tabId: number; token: string };
  try {
    await browser.tabs.update(shown.tabId, { url });
    await browser.windows.update(shown.windowId, { focused: true });
  } catch {
    return false; // It was closed.
  }
  await browser.storage.session.remove(PENDING + shown.token);
  await browser.storage.session.set({ [REASON]: { ...shown, token } });
  return true;
}

/** What the window with this token was opened for. Only the first call gets it. */
export async function takePending(token: string): Promise<PendingClip | undefined> {
  const key = PENDING + token;
  const { [key]: stored } = await browser.storage.session.get(key);
  if (!stored) return undefined;
  await browser.storage.session.remove(key);
  return (stored as Stored).pending;
}

/** Has to be called when the background starts. Frees what windows leave behind. */
export function watchWindows(): void {
  // Not in Safari on an iPhone
  browser.windows?.onRemoved.addListener((windowId) => {
    void cleanUpAfter(windowId).catch(logFailure);
  });
  void removeOutdated().catch(logFailure);
}

async function cleanUpAfter(windowId: number): Promise<void> {
  const left = opened.get(windowId);
  opened.delete(windowId);
  // It may have been closed before it had asked for its content, or while it got that.
  if (left) await forget(left.token, left.ids);
  const { [REASON]: known } = await browser.storage.session.get(REASON);
  if ((known as { windowId: number } | undefined)?.windowId === windowId)
    await browser.storage.session.remove(REASON);
}

/** Never fails. */
async function forget(token: string, ids: string[]): Promise<void> {
  await browser.storage.session.remove(PENDING + token).catch(logFailure);
  await discardContent(ids).catch(logFailure);
}

/** Of windows that never asked, from before the background was stopped. */
async function removeOutdated(): Promise<void> {
  const stored = await browser.storage.session.get();
  const outdated = Object.entries(stored).filter(
    ([key, value]) =>
      key.startsWith(PENDING) && (value as Stored).since < Date.now() - LIFETIME,
  );
  if (outdated.length) await browser.storage.session.remove(outdated.map(([key]) => key));
}

function logFailure(error: unknown): void {
  console.warn('What a window was opened for could not be freed', error);
}

// ------------------------------------------------------------------- what it is opened for

/**
 * Opens a window for a request instead of saving. Never rejects. The result is about that
 * alone: with a window there is nothing saved yet, which is no failure. `prepared` is what
 * it is to show, if somebody has begun to read that.
 */
export async function openInstead(
  request: ClipRequest,
  mode: PendingClip['mode'],
  prepared = (mode === 'edit' ? prepareEdit : prepareConfirm)(request),
): Promise<JobResult> {
  try {
    await openClipper(await prepared);
    return { ok: false, error: 'cancelled' };
  } catch (error) {
    return failed(request, error);
  }
}

/** Reads the page or takes the picture, so that only title and tags are missing. */
export function prepareConfirm(request: ClipRequest, parts?: JobParts): Promise<PendingClip> {
  const prepare = async (job: Job): Promise<PendingClip> => {
    const captured = await captureForWindow(job);
    return handOver(job, { mode: 'confirm', source: captured.request.source, ...captured });
  };
  return withJob(request, prepare, { parts });
}

/** Reads the page that was clicked, if that is possible right away. For the popup as well. */
export function prepareEdit(request: ClipRequest, parts?: JobParts): Promise<PendingClip> {
  const { action, source, url = '' } = request;
  const prepare = async (job: Job): Promise<PendingClip> => {
    let id: string;
    try {
      const page = await inTime(job, () => readClicked(source, url), NAME_TIMEOUT);
      id = await job.workspace.putPage(await withPicture(job, page));
      job.held.add(id);
    } catch (error) {
      if (error instanceof ClipError && error.code === 'tabChanged') throw error;
      // The window goes on waiting for a page that is still loading, or says why it can't
      // be read. Some things can be done without.
      return { mode: 'edit', source, request };
    }
    const captured = { id, kind: 'page' } as const;
    return handOver(job, { mode: 'edit', source, request: { action, source, captured } });
  };
  return withJob(request, prepare, { parts });
}

/** From here on, the workspace gives the content up by itself if no window asks for it. */
async function handOver({ workspace, held }: Job, pending: PendingClip): Promise<PendingClip> {
  for (const id of contentOf(pending)) {
    await workspace.letExpire(id);
    held.delete(id);
  }
  return pending;
}
