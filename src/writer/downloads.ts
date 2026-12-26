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
  /** In Firefox, one that is paused is interrupted as well, as if the user had cancelled it. */
  paused?: boolean;
  /** Empty as long as the browser asks where to save. */
  filename?: string;
}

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
  const waiting = new Map<number, (change: Progress) => void>();
  /** The addresses of the files this background is saving. */
  const saving = new Set<string>();

  // Safari has no downloads. Everything else still has to work there.
  browser.downloads?.onChanged.addListener(({ id, state, error }) => {
    const tell = waiting.get(id);
    if (tell) tell({ state: state?.current, error: error?.current });
    else if (state?.current && state.current !== 'in_progress')
      void cleanUpAfterRestart(id).catch(logFailedCleanUp);
  });

  async function cleanUpAfterRestart(downloadId: number): Promise<void> {
    const [item] = await browser.downloads.search({ id: downloadId });
    // Someone else's download, or one of ours whose ID is not known yet
    if (!item || saving.has(item.url)) return;
    const { [item.url]: contentId } = await browser.storage.session.get(item.url);
    if (typeof contentId !== 'string') return;
    await cleanUp(item.url, contentId);
    await parts.closeWorkspaceIfIdle();
  }

  async function cleanUp(url: string, contentId: string): Promise<void> {
    await parts.release(contentId);
    await browser.storage.session.remove(url);
  }

  /** Fails if the download does. After `limit`, it goes on without anybody waiting for it. */
  async function waitForEnd(id: number, limit?: number): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let secondLook: ReturnType<typeof setTimeout> | undefined;
    try {
      const { state, error } = await new Promise<Progress>((resolve, reject) => {
        const look = async (change: Progress = {}, isLast = false) => {
          const [item] = await browser.downloads.search({ id });
          // Other extensions may have taken it out of the list already.
          const now: Progress = item ?? change;
          if (limit && now.filename) timer ??= setTimeout(() => resolve({}), limit);
          if (now.state === 'complete') resolve(now);
          if (now.state !== 'interrupted' || now.paused) return;
          if (now.error || isLast) resolve(now);
          else
            secondLook ??= setTimeout(() => {
              secondLook = undefined;
              look(change, true).catch(reject);
            }, REASON_WITHIN);
        };
        waiting.set(id, (change) => void look(change).catch(reject));
        // It may have ended before its ID was known here.
        look().catch(reject);
      });
      if (state === 'interrupted') throw new Error(error ?? state);
    } finally {
      clearTimeout(timer);
      clearTimeout(secondLook);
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
        // with the folder or the address shows soon. Asked by us, the user may take longer.
        await waitForEnd(id, /^file:/i.test(url) || options.ask ? undefined : LIMIT);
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
