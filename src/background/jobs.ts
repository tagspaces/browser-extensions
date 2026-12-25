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
import { browser } from 'wxt/browser';
import { loadSettings } from '../shared/settings';
import { ClipError, type ClipRequest, type JobResult } from '../shared/types';
import type { Workspace } from '../workspace/workspace';
import { getWriter, type Writer } from '../writer/writer';
import { ACTIONS } from './actions';

/** What a job works with. Tests bring their own. */
export interface JobParts {
  workspace: Workspace;
  closeWorkspaceIfIdle(): Promise<void>;
  writer: Writer;
}

/** Saves what is asked for. Never rejects. */
export async function runJob(
  request: ClipRequest,
  parts: JobParts = { workspace: getWorkspace(), closeWorkspaceIfIdle, writer: getWriter() },
): Promise<JobResult> {
  const letSleep = keepAwake();
  // Pages and files of this job that the workspace holds
  const held = new Set<string>();
  if (request.captured) held.add(request.captured.id);
  try {
    return await save(request, parts, held);
  } catch (error) {
    // The result only has a code.
    console.warn(`Saving failed (${request.action})`, error);
    return { ok: false, error: error instanceof ClipError ? error.code : 'convertFailed' };
  } finally {
    await releaseAll(held, parts.workspace);
    // If it stays open, the next job closes it.
    await parts.closeWorkspaceIfIdle().catch(() => {});
    letSleep();
  }
}

/** Never rejects: the result of a job does not depend on it. */
async function releaseAll(held: Set<string>, workspace: Workspace): Promise<void> {
  for (const id of held) {
    held.delete(id);
    await workspace.release(id).catch((error: unknown) => {
      console.warn('Captured content could not be released', error);
    });
  }
}

// Chrome stops the background after 30 s without an event or a call to the
// browser. So does Firefox, and pages, files and their addresses are lost with it.
const CALL_EVERY = 20_000;

/** Keeps the background running until the returned function is called. */
function keepAwake(): () => void {
  const timer = setInterval(() => void browser.runtime.getPlatformInfo(), CALL_EVERY);
  return () => clearInterval(timer);
}

async function save(
  request: ClipRequest,
  { workspace, writer }: JobParts,
  held: Set<string>,
): Promise<JobResult> {
  const settings = await loadSettings();
  const captured =
    request.captured?.kind === 'page' ? await workspace.getPage(request.captured.id) : undefined;
  const tab = await browser.tabs.get(request.source.tabId).catch((error: unknown) => {
    // Not needed for a page that was read before.
    if (captured) return undefined;
    throw error;
  });
  const { action } = request;
  const run = ACTIONS[action];
  if (!run) throw new ClipError('convertFailed', new Error(`"${action}" cannot be saved yet`));

  const { outcome, fileName } = await run({
    request,
    settings,
    options: {
      subfolder: settings.downloadSubfolder,
      ask: settings.alwaysAskWhereToSave,
      // If the tab is gone, it may have been a private one.
      incognito: tab?.incognito ?? (await browser.extension.isAllowedIncognitoAccess()),
    },
    workspace,
    writer,
    captured,
    tab: { url: tab?.url ?? '', title: tab?.title ?? '' },
    url: captured?.url ?? tab?.url ?? '',
    async hold(page) {
      const id = await workspace.putPage(page);
      held.add(id);
      return id;
    },
    releaseHeld: () => releaseAll(held, workspace),
  });
  return outcome === 'saved' ? { ok: true, fileName } : { ok: false, error: 'cancelled' };
}
