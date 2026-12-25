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

// What the toolbar button tells about the jobs, also when no popup is open.
import { browser } from 'wxt/browser';
import { t } from '../shared/i18n';
import { REASONS } from '../shared/reasons';
import type { ClipErrorCode, ClipSource, JobResult } from '../shared/types';
import { openClipper } from './clipper-window';

const CHECK_MARK_FOR = 3_000;
const COLORS = { '…': '#5f6368', '✓': '#0c7a5b', '!': '#c62828' };
/** Where the browser keeps the code of the last error while the background is stopped. */
const ERROR_KEY = 'lastError';

let running = 0;
/** The last error, until the clipper is opened or something is saved after it. */
let error: ClipErrorCode | undefined;
/** Whether the button has shown the error. While jobs run, it does not. */
let errorSeen = false;
/** Of the jobs that ran together */
let anySaved = false;
let anyFailed = false;
/** Set as long as the check mark is there. */
let checkMark: ReturnType<typeof setTimeout> | undefined;

let changes: Promise<void> = Promise.resolve();

/** Makes a change and shows it, one after another. Never rejects: no job depends on it. */
function change(work: () => void | Promise<void>): Promise<void> {
  changes = changes
    .then(work)
    .catch(logFailure)
    .then(show)
    .catch(logFailure);
  return changes;
}

function logFailure(reason: unknown): void {
  console.warn('The toolbar button could not be brought up to date', reason);
}

/**
 * Has to be called when the background starts, before anything else here. The button
 * still shows what it did when the background was stopped. An error is still of interest,
 * but the jobs of that time are gone.
 */
export function restoreFeedback(): Promise<void> {
  return change(async () => {
    const { [ERROR_KEY]: code } = await browser.storage.session.get(ERROR_KEY);
    if (typeof code === 'string' && Object.hasOwn(REASONS, code)) error = code as ClipErrorCode;
  });
}

export function showProgress(): Promise<void> {
  return change(() => {
    if (!running) anySaved = anyFailed = false;
    running++;
    clearTimeout(checkMark);
    checkMark = undefined;
  });
}

/**
 * Has to follow one call of `showProgress`. `source` is there if the job was started from
 * the menu: then no other part of the extension shows how it ended.
 */
export function showResult(result: JobResult, source?: ClipSource): Promise<void> {
  return change(async () => {
    running--;
    if (result.ok) {
      anySaved = true;
      // An error from before is outdated, but not one of a job that ran at the same time.
      if (!anyFailed) await keepError(undefined);
    } else if (result.error !== 'cancelled') {
      anyFailed = true;
      if (!(source && (await isShownInWindow(result.error, source)))) await keepError(result.error);
    }
    if (!running && anySaved && !error)
      checkMark = setTimeout(() => {
        void change(() => {
          checkMark = undefined;
        });
      }, CHECK_MARK_FOR);
  });
}

/** Opens a window with the reason if nobody can see the button. */
async function isShownInWindow(code: ClipErrorCode, source: ClipSource): Promise<boolean> {
  try {
    // Some supported browsers can't say.
    const settings = await browser.action.getUserSettings?.();
    if (settings?.isOnToolbar !== false) return false;
    await openClipper({ mode: 'edit', source, error: code });
    return true;
  } catch (reason) {
    logFailure(reason);
    return false;
  }
}

/** The user has seen the reason, or is about to look at something else. */
export function clearError(): Promise<void> {
  return change(async () => {
    // One that waits for other jobs to end is news to the user.
    if (errorSeen) await keepError(undefined);
  });
}

async function keepError(code: ClipErrorCode | undefined): Promise<void> {
  error = code;
  errorSeen = false;
  if (code) await browser.storage.session.set({ [ERROR_KEY]: code });
  else await browser.storage.session.remove(ERROR_KEY);
}

async function show(): Promise<void> {
  const text = running ? '…' : error ? '!' : checkMark !== undefined ? '✓' : '';
  if (text === '!') errorSeen = true;
  if (text) await browser.action.setBadgeBackgroundColor({ color: COLORS[text] });
  await browser.action.setBadgeText({ text });
  // The other text is that of the manifest.
  await browser.action.setTitle({ title: text === '!' ? REASONS[error!]() : t('appLauncher') });
}
