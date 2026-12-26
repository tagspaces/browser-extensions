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
import { withCauses } from '../shared/reasons';
import { loadSettings } from '../shared/settings';
import {
  ClipError,
  type CapturedFile,
  type CapturedPage,
  type ClipRequest,
  type JobResult,
} from '../shared/types';
import { storeFile } from '../workspace/files';
import type { Workspace } from '../workspace/workspace';
import { getWriter, type Writer } from '../writer/writer';
import { carryOut, type Job } from './actions';
import { isSamePage } from './page-reader';

/** What a job works with. Tests bring their own. */
export interface JobParts {
  workspace: Workspace;
  closeWorkspaceIfIdle(): Promise<void>;
  writer: Writer;
}

/** What was sent along with a request, if the workspace does not have it. */
export interface Content {
  page?: CapturedPage;
  file?: CapturedFile;
}

const ownParts = (): JobParts => ({
  workspace: getWorkspace(),
  closeWorkspaceIfIdle,
  writer: getWriter(),
});

/**
 * Saves what is asked for, of the page or as the file sent along if there is one. Never rejects.
 * `signal` gives the job up, but only until it has its page.
 */
export async function runJob(
  request: ClipRequest,
  parts: JobParts = ownParts(),
  content?: Content,
  signal?: AbortSignal,
): Promise<JobResult> {
  try {
    const { outcome, fileName } = await withJob(request, carryOut, { parts, content, signal });
    return outcome === 'saved' ? { ok: true, fileName } : { ok: false, error: 'cancelled' };
  } catch (error) {
    return signal?.aborted ? { ok: false, error: 'cancelled' } : failed(request, error);
  }
}

/** The result of a job that failed. It does not have all of the error, so that is logged. */
export function failed({ action }: ClipRequest, error: unknown): JobResult {
  console.warn(`Saving failed (${action}): ${withCauses(error)}`, error);
  if (!(error instanceof ClipError)) return { ok: false, error: 'convertFailed' };
  const { code, detail } = error;
  return { ok: false, error: code, ...(detail && { detail }) };
}

/** Does work that belongs to a request, and cleans up behind it. Fails if the work does. */
export async function withJob<T>(
  request: ClipRequest,
  work: (job: Job) => Promise<T>,
  options: { parts?: JobParts; content?: Content; signal?: AbortSignal } = {},
): Promise<T> {
  const { parts = ownParts(), content: { page, file } = {}, signal } = options;
  // What the workspace holds for this job
  const held = new Set<string>();
  if (request.captured) held.add(request.captured.id);
  let kept: Promise<unknown> = Promise.resolve();
  const letSleep = keepAwake(() => {
    // It may have to wait for its turn longer than the workspace waits for it.
    const calls = [...held].map((id) => parts.workspace.keep(id).catch(() => {}));
    kept = Promise.all([kept, ...calls]);
  });
  try {
    if (page) {
      const id = await parts.workspace.putPage(page);
      held.add(id);
      request = { ...request, captured: { id, kind: 'page' } };
    }
    if (file) {
      const { id } = await storeFile(parts.workspace, file);
      held.add(id);
      request = { ...request, captured: { id, kind: 'file' } };
    }
    return await work(await setUp(request, parts, held, signal));
  } finally {
    await releaseAll(held, parts.workspace);
    // From here on nothing is kept. A call still under way would open the workspace again.
    await kept;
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

/**
 * Keeps the background running until the returned function is called, and does
 * `also` from time to time.
 */
function keepAwake(also: () => void): () => void {
  const timer = setInterval(() => {
    void browser.runtime.getPlatformInfo();
    also();
  }, CALL_EVERY);
  return () => clearInterval(timer);
}

async function setUp(
  request: ClipRequest,
  { workspace, writer }: JobParts,
  held: Set<string>,
  signal?: AbortSignal,
): Promise<Job> {
  const settings = await loadSettings();
  const { source } = request;
  const captured =
    request.captured?.kind === 'page' ? await workspace.getPage(request.captured.id) : undefined;
  const tab = await browser.tabs.get(source.tabId).catch((error: unknown) => {
    // Not needed for what was captured before.
    if (request.captured) return undefined;
    throw new ClipError('tabChanged', error);
  });
  // What was captured has its own address, and is checked where the tab is needed for it.
  if (request.url !== undefined && !request.captured && !isSamePage(tab?.url, request.url))
    throw new ClipError('tabChanged');
  return {
    request,
    settings,
    options: {
      subfolder: settings.downloadSubfolder,
      ask: settings.alwaysAskWhereToSave,
      // If the tab is gone, it may have been a private one.
      incognito:
        source.incognito ??
        tab?.incognito ??
        (await browser.extension.isAllowedIncognitoAccess()),
    },
    workspace,
    writer,
    captured,
    tab: { url: tab?.url ?? '', title: tab?.title ?? '' },
    held,
    signal,
    releaseHeld: () => releaseAll(held, workspace),
  };
}
