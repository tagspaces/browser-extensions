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

import { closeWorkspaceIfIdle, getWorkspace } from '#workspace-host';
import type { ReadyFile } from '../workspace/workspace';
import { createDownloadsWriter } from './downloads';

export interface SaveOptions {
  /** Inside Downloads, written with `/`. Empty means Downloads itself. */
  subfolder: string;
  ask: boolean;
  /** Keeps a save from a private window out of the history. */
  incognito: boolean;
}

/** Puts files on disk. A failure is a ClipError with the reason, and what the browser says. */
export interface Writer {
  /** Done when the file is complete. In any case, it releases the file's content. */
  writeFile(file: ReadyFile, name: string, options: SaveOptions): Promise<'saved' | 'cancelled'>;
  /**
   * Done when the file is complete. One from the web is also done if it takes longer than 5
   * seconds, not counting the time until the server answers and a place is chosen for it. If
   * `ask` is set, there is no limit.
   */
  writeUrl(url: string, name: string, options: SaveOptions): Promise<'saved' | 'cancelled'>;
}

let writer: Writer | undefined;

/**
 * The first call also starts listening for finished downloads, so make it when
 * the background starts.
 */
export function getWriter(): Writer {
  writer ??= createDownloadsWriter({
    release: (id) => getWorkspace().release(id),
    closeWorkspaceIfIdle,
  });
  return writer;
}
