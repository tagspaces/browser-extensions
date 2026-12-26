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
import { detailOf } from '../shared/reasons';
import { ClipError, type ClipErrorCode } from '../shared/types';
import type { SaveOptions, Writer } from './writer';

// How long to wait for a file from the web, once the browser knows where it goes
const LIMIT = 5_000;
// Firefox says that a download was interrupted, and a moment later why.
const REASON_WITHIN = 1_000;

/** What the browser tells of a download. */
interface Progress {
  state?: string;
  error?: string;
  /** Chrome leaves this set if one that is paused fails or is cancelled. */
  paused?: boolean;
  /** Empty as long as the browser asks where to save. */
  filename?: string;
}

/**
 * For one that is taken out of the list before its end. Chrome stops it then. Firefox
 * goes on with it, but never tells of its end any more.
 */
const REMOVED: Progress = { state: 'interrupted', error: 'USER_CANCELED' };

/** In Firefox, a paused download is interrupted as well, as if the user had cancelled it. */
const isOnlyPaused = ({ paused }: Progress) => paused && import.meta.env.BROWSER === 'firefox';

/**
 * Saves with the browser's download function. The browser goes on with a
 * download when the background is stopped. The next one then frees the content,
 * whose ID is in `storage.session` under the address of the file until then.
 */
export function createDownloadsWriter(parts: {
  release(id: string): Promise<void>;
  closeWorkspaceIfIdle(): Promise<void>;
}): Writer {
  /** Downloads this background waits for, by their ID. */
  const waiting = new Map<number, { change(news: Progress): void; removed(): void }>();
  /** The addresses of the files this background is saving, or has freed for an earlier one. */
  const saving = new Set<string>();

  // Safari has no downloads. Everything else still has to work there.
  browser.downloads?.onChanged.addListener(({ id, ...changes }) => {
    const news: Progress = Object.fromEntries(
      Object.entries(changes).map(([key, { current }]) => [key, current ?? undefined]),
    );
    const download = waiting.get(id);
    if (download) download.change(news);
    else if (news.state && news.state !== 'in_progress')
      void cleanUpAfterRestart().catch(logFailedCleanUp);
  });
  // From the list of downloads, by the user or by another extension
  browser.downloads?.onErased.addListener((id) => {
    const download = waiting.get(id);
    if (download) download.removed();
    else void cleanUpAfterRestart().catch(logFailedCleanUp);
  });

  /** Frees what an earlier background was saving, unless its download is still running. */
  async function cleanUpAfterRestart(): Promise<void> {
    let cleaned = false;
    for (const [url, contentId] of Object.entries(await browser.storage.session.get())) {
      if (!url.startsWith('blob:') || saving.has(url)) continue;
      const [item] = await browser.downloads.search({ url });
      if (item?.state === 'in_progress' || saving.has(url)) continue;
      saving.add(url);
      await cleanUp(url, contentId as string);
      cleaned = true;
    }
    if (cleaned) await parts.closeWorkspaceIfIdle();
  }

  async function cleanUp(url: string, contentId: string): Promise<void> {
    await parts.release(contentId);
    await browser.storage.session.remove(url);
  }

  /** Fails if the download does. After `limit`, it goes on without anybody waiting for it. */
  async function waitForEnd(id: number, limit?: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let noReason: ReturnType<typeof setTimeout> | undefined;
    try {
      const { state, error } = await new Promise<Progress>((resolve, reject) => {
        let known: Progress | undefined;
        const change = (news: Progress) => {
          const now = (known = { ...known, ...news });
          if (limit && now.filename) timer ??= setTimeout(() => resolve({}), limit);
          clearTimeout(noReason);
          if (now.state === 'complete') resolve(now);
          if (now.state !== 'interrupted' || isOnlyPaused(now)) return;
          if (now.error) resolve(now);
          else noReason = setTimeout(() => resolve(now), REASON_WITHIN);
        };
        // It may have ended before its ID was known here.
        const firstLook = browser.downloads.search({ id }).then(([item]) => {
          // What came meanwhile is newer.
          if (item) change({ ...item, ...known });
          // Another extension has taken it out of the list as soon as it was complete.
          else if (!known) resolve({});
        });
        firstLook.catch(reject);
        // Nothing changes any more if it had ended before.
        const removed = () => void firstLook.then(() => resolve(REMOVED), reject);
        waiting.set(id, { change, removed });
      });
      if (state === 'interrupted') throw new Error(error ?? state);
    } finally {
      clearTimeout(timer);
      clearTimeout(noReason);
      waiting.delete(id);
    }
  }

  return {
    async writeFile(file, name, options) {
      saving.add(file.url);
      try {
        return await savedOrCancelled(async () => {
          await browser.storage.session.set({ [file.url]: file.id });
          await waitForEnd(await start(file.url, name, options));
        }, options);
      } finally {
        // The file is saved or not, whatever happens here.
        await cleanUp(file.url, file.id).catch(logFailedCleanUp);
        saving.delete(file.url);
      }
    },
    writeUrl: (url, name, options) =>
      savedOrCancelled(async () => {
        const id = await start(url, name, options);
        // A local file takes no time. One from the web can take very long, but what is wrong
        // with the folder or the address shows soon.
        await waitForEnd(id, /^file:/i.test(url) ? undefined : LIMIT);
      }, options),
  };
}

function start(url: string, name: string, options: SaveOptions): Promise<number> {
  return browser.downloads.download({
    url,
    filename: options.subfolder ? `${options.subfolder}/${name}` : name,
    // Left out, the browser's own setting decides.
    ...(options.ask && { saveAs: true }),
    // Chrome rejects this option.
    ...(options.incognito && import.meta.env.BROWSER === 'firefox' && { incognito: true }),
  });
}

/** Firefox rejects with "Download canceled by the user", Chrome reports USER_CANCELED. */
async function savedOrCancelled(
  save: () => Promise<void>,
  { subfolder }: SaveOptions,
): Promise<'saved' | 'cancelled'> {
  try {
    await save();
    return 'saved';
  } catch (error) {
    // Without downloads, as in Safari, the browser has said nothing.
    const detail = browser.downloads && detailOf(error);
    if (detail && /cancel/i.test(detail)) return 'cancelled';
    throw new ClipError(codeFor(detail, subfolder), error, detail);
  }
}

// What Chrome says if it can't make the folder, among other things. It has the same codes
// for a refused download as for one that it stopped later.
const CHROME_FOLDER = /FILE_FAILED|FILE_ACCESS_DENIED/;
// In Firefox, FILE_FAILED is for a file that can't be written, also if the disk is full.
const FIREFOX_FOLDER = /An unexpected error occurred/;

function codeFor(detail = '', subfolder: string): ClipErrorCode {
  if (detail.includes('FILE_NO_SPACE')) return 'noSpace';
  const folderFailed = import.meta.env.BROWSER === 'firefox' ? FIREFOX_FOLDER : CHROME_FOLDER;
  return subfolder && folderFailed.test(detail) ? 'subfolderFailed' : 'saveFailed';
}

function logFailedCleanUp(error: unknown): void {
  console.warn('A saved file could not be released', error);
}
