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
import { ClipError } from '../shared/types';
import type { SaveOptions, Writer } from './writer';

/** How a download ended. `error` is set if it was interrupted. */
interface End {
  state: string;
  error?: string;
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
  const waiting = new Map<number, (end: End) => void>();
  /** The addresses of the files this background is saving. */
  const saving = new Set<string>();

  // Safari has no downloads. Everything else still has to work there.
  browser.downloads?.onChanged.addListener(({ id, state, error }) => {
    if (!state?.current || state.current === 'in_progress') return;
    const end = waiting.get(id);
    if (end) end({ state: state.current, error: error?.current });
    else void cleanUpAfterRestart(id).catch(logFailedCleanUp);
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

  /** Fails if the download does. */
  async function waitForEnd(id: number): Promise<void> {
    try {
      const { state, error } = await new Promise<End>((resolve, reject) => {
        waiting.set(id, resolve);
        // It may have ended before its ID was known here.
        browser.downloads.search({ id }).then(([item]) => {
          if (item && item.state !== 'in_progress') resolve(item);
        }, reject);
      });
      if (state !== 'complete') throw new Error(error ?? state);
    } finally {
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
        });
      } finally {
        // The file is saved or not, whatever happens here.
        await cleanUp(file.url, file.id).catch(logFailedCleanUp);
        saving.delete(file.url);
      }
    },
    writeUrl: (url, name, options) =>
      savedOrCancelled(async () => {
        const id = await start(url, name, options);
        // It takes no time, and the page may name one that is not there.
        if (/^file:/i.test(url)) await waitForEnd(id);
      }),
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
async function savedOrCancelled(save: () => Promise<void>): Promise<'saved' | 'cancelled'> {
  try {
    await save();
    return 'saved';
  } catch (error) {
    if (/cancel/i.test(String((error as Error)?.message))) return 'cancelled';
    throw new ClipError('saveFailed', error);
  }
}

function logFailedCleanUp(error: unknown): void {
  console.warn('A saved file could not be released', error);
}
