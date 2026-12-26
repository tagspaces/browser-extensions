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

// Large files on their way to the workspace and back. They go in parts: a file can have more
// characters than a page has memory for, if it needs them several times as one text.
import type { CapturedFile } from '../shared/types';
import type { ReadyFile, Workspace } from './workspace';

export async function fetchFile(workspace: Workspace, id: string): Promise<CapturedFile> {
  const { base64, mime, extension, count } = await workspace.getFile(id);
  const parts = [base64];
  while (parts.length < count) parts.push((await workspace.getFile(id, parts.length)).base64);
  return { parts, mime, extension };
}

/** `expires` is for the finished file, as in `putFile`. */
export async function storeFile(
  workspace: Workspace,
  { parts, mime, extension }: CapturedFile,
  options: { expires?: boolean } = {},
): Promise<ReadyFile> {
  if (parts.length === 1)
    return workspace.putFile({ base64: parts[0]!, mime, extension, ...options });
  const ids: string[] = [];
  try {
    for (const base64 of parts)
      // The page that has the rest may be gone before that is there.
      ids.push((await workspace.putFile({ base64, mime: '', extension, expires: true })).id);
    return await workspace.joinFiles(ids, { mime, extension, ...options });
  } catch (error) {
    // They would take up memory until they expire.
    await Promise.allSettled(ids.map((id) => workspace.release(id)));
    throw error;
  }
}
