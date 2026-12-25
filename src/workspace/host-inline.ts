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


// Runs the conversion workspace inside the background page (Firefox, Safari).
import { serveWorkspace } from './rpc';
import { createWorkspace, type Workspace } from './workspace';

let workspace: Workspace | undefined;

/** The first call also starts answering the popup, so make it when the background starts. */
export function getWorkspace(): Workspace {
  if (!workspace) {
    workspace = createWorkspace({ fetch, now: () => new Date() });
    serveWorkspace(workspace);
  }
  return workspace;
}

/** Frees what may still be there. */
export async function discardContent(ids: string[]): Promise<void> {
  await Promise.all(ids.map((id) => getWorkspace().release(id)));
}

/** Nothing to do: there is no page of its own. */
export async function closeWorkspaceIfIdle(): Promise<void> {}
