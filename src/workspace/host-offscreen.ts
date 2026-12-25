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


// Runs the conversion workspace in a hidden offscreen page (Chrome).
import { browser } from 'wxt/browser';
import { connectWorkspace, requestClose } from './rpc';
import type { Workspace } from './workspace';

let opening: Promise<void> | undefined;

// Chrome allows one hidden page, so calls made while it opens wait for the same one.
function ensureOpen(): Promise<void> {
  opening ??= open().finally(() => (opening = undefined));
  return opening;
}

async function isOpen(): Promise<boolean> {
  const contexts = await browser.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] });
  return contexts.length > 0;
}

async function open(): Promise<void> {
  if (await isOpen()) return;
  await browser.offscreen.createDocument({
    url: 'offscreen.html',
    reasons: ['DOM_PARSER', 'BLOBS'],
    justification: 'Converts web pages to files, which needs a DOM.',
  });
}

const workspace = connectWorkspace(ensureOpen);

/** Every call opens the hidden page if necessary. */
export function getWorkspace(): Workspace {
  return workspace;
}

/** Frees what may still be there. The hidden page is not opened for that. */
export async function discardContent(ids: string[]): Promise<void> {
  if (!ids.length || !(await isOpen())) return;
  await Promise.all(ids.map((id) => workspace.release(id)));
  await requestClose();
}

/**
 * The hidden page closes itself. `offscreen.closeDocument` would not do: it could
 * hit a page that has been opened again in the meantime.
 */
export async function closeWorkspaceIfIdle(): Promise<void> {
  await requestClose();
}
