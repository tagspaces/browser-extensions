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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { JobResult } from '../src/shared/types';

// Has tests of its own.
const openClipper = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../src/background/clipper-window', () => ({ openClipper }));

type Feedback = typeof import('../src/background/feedback');

const SAVED: JobResult = { ok: true, fileName: 'a.html' };
const FAILED: JobResult = { ok: false, error: 'imageFailed' };
const CANCELLED: JobResult = { ok: false, error: 'cancelled' };
const NOTHING = { text: '', title: 'appLauncher' };
const REASON = { text: '!', title: 'errorImageFailed' };

/** The browser keeps this while the background is stopped. */
let shown: { text: string; title: string };
let feedback: Feedback;

/** What is held in variables is gone then. */
async function startBackground() {
  vi.resetModules();
  feedback = await import('../src/background/feedback');
  await feedback.restoreFeedback();
}

beforeEach(async () => {
  fakeBrowser.reset();
  openClipper.mockReset();
  vi.useFakeTimers();
  shown = { text: '', title: 'appLauncher' };
  vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
  vi.spyOn(browser.action, 'setBadgeText').mockImplementation((async ({ text }: { text: string }) => {
    shown.text = text;
  }) as never);
  vi.spyOn(browser.action, 'setTitle').mockImplementation((async ({ title }: { title: string }) => {
    shown.title = title;
  }) as never);
  vi.spyOn(browser.action, 'setBadgeBackgroundColor').mockImplementation((async () => {}) as never);
  await startBackground();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('shows progress, then a check mark for 3 seconds', async () => {
  await feedback.showProgress();
  expect(shown).toEqual({ ...NOTHING, text: '…' });
  await feedback.showResult(SAVED);
  expect(shown).toEqual({ ...NOTHING, text: '✓' });
  await vi.advanceTimersByTimeAsync(2900);
  expect(shown.text).toBe('✓');
  await vi.advanceTimersByTimeAsync(200);
  expect(shown).toEqual(NOTHING);
});

it('shows progress as long as any job runs, and the check mark after the last one', async () => {
  await feedback.showProgress();
  await feedback.showProgress();
  await feedback.showResult(SAVED);
  expect(shown.text).toBe('…');
  await vi.advanceTimersByTimeAsync(5000);
  expect(shown.text).toBe('…');
  await feedback.showResult(SAVED);
  expect(shown.text).toBe('✓');
  // The next one starts while it is there, and must not lose its sign to the old timer.
  await vi.advanceTimersByTimeAsync(2000);
  await feedback.showProgress();
  await feedback.showResult(SAVED);
  await vi.advanceTimersByTimeAsync(2900);
  expect(shown.text).toBe('✓');
  await vi.advanceTimersByTimeAsync(200);
  expect(shown).toEqual(NOTHING);
});

it('shows an error with its reason until the clipper is opened', async () => {
  await feedback.showProgress();
  await feedback.showResult(FAILED);
  expect(shown).toEqual(REASON);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(shown).toEqual(REASON);
  await feedback.clearError();
  expect(shown).toEqual(NOTHING);
  expect(await browser.storage.session.get()).toEqual({});
});

it('leaves nothing for a job that the user cancelled', async () => {
  await feedback.showProgress();
  await feedback.showResult(CANCELLED);
  expect(shown).toEqual(NOTHING);
});

it('comes back to an error that nobody has seen if the next job is cancelled', async () => {
  await feedback.showProgress();
  await feedback.showResult(FAILED);
  await feedback.showProgress();
  expect(shown).toEqual({ ...NOTHING, text: '…' });
  await feedback.showResult(CANCELLED);
  expect(shown).toEqual(REASON);
});

it.each([
  ['first', [FAILED, SAVED]],
  ['last', [SAVED, FAILED]],
])('ends with the error if one of two jobs fails (%s)', async (_when, results) => {
  await feedback.showProgress();
  await feedback.showProgress();
  for (const result of results) await feedback.showResult(result);
  expect(shown).toEqual(REASON);
  await vi.advanceTimersByTimeAsync(5000);
  expect(shown).toEqual(REASON);
});

it('forgets an error once something was saved after it', async () => {
  await feedback.showProgress();
  await feedback.showResult(FAILED);
  await feedback.showProgress();
  await feedback.showResult(SAVED);
  expect(shown).toEqual({ ...NOTHING, text: '✓' });
  await startBackground();
  expect(shown).toEqual(NOTHING);
});

it('goes on showing progress when the clipper is opened', async () => {
  await feedback.showProgress();
  await feedback.clearError();
  expect(shown.text).toBe('…');
});

it('keeps an error that was still hidden when the clipper was opened', async () => {
  await feedback.showProgress();
  await feedback.showProgress();
  await feedback.showResult(FAILED);
  expect(shown.text).toBe('…');
  await feedback.clearError();
  await feedback.showResult(SAVED);
  expect(shown).toEqual(REASON);
  // The same goes for one that takes the place of an error from before.
  await feedback.showProgress();
  await feedback.showProgress();
  await feedback.showResult(FAILED);
  await feedback.clearError();
  await feedback.showResult(SAVED);
  expect(shown).toEqual(REASON);
  // This one was visible before the job, so it is known.
  await feedback.showProgress();
  await feedback.clearError();
  await feedback.showResult(CANCELLED);
  expect(shown).toEqual(NOTHING);
});

it('shows no progress of a job that ended with the background', async () => {
  await feedback.showProgress();
  await startBackground();
  expect(shown).toEqual(NOTHING);
});

it('tells what the browser said about it, also after the background was stopped', async () => {
  await feedback.showProgress();
  await feedback.showResult({ ok: false, error: 'saveFailed', detail: 'FILE_FAILED' });
  const reason = { text: '!', title: 'errorSaveFailed (FILE_FAILED)' };
  expect(shown).toEqual(reason);
  await startBackground();
  expect(shown).toEqual(reason);
});

it('keeps an error while the background is stopped, until the clipper is opened', async () => {
  await feedback.showProgress();
  await feedback.showResult(FAILED);
  expect(Object.values(await browser.storage.session.get())).toEqual([{ error: 'imageFailed' }]);
  await startBackground();
  expect(shown).toEqual(REASON);
  await feedback.clearError();
  await startBackground();
  expect(shown).toEqual(NOTHING);
});

it('ignores an error that this version does not know', async () => {
  for (const lastError of ['imageFailed', { error: 'toString' }, null]) {
    await browser.storage.session.set({ lastError });
    await startBackground();
    expect(shown).toEqual(NOTHING);
  }
});

it('shows the job that has started the background', async () => {
  await feedback.showProgress();
  vi.resetModules();
  feedback = await import('../src/background/feedback');
  void feedback.restoreFeedback();
  await feedback.showProgress();
  expect(shown.text).toBe('…');
});

it('shows how a job ended also if that cannot be stored', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(browser.storage.session, 'set').mockRejectedValue(new Error('Full'));
  await feedback.showProgress();
  await feedback.showResult(FAILED);
  expect(shown).toEqual(REASON);
});

it('never fails, as no job depends on it', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(browser.action.setBadgeText).mockRejectedValueOnce(new Error('No icon'));
  await expect(feedback.showProgress()).resolves.toBeUndefined();
  expect(warn).toHaveBeenCalled();
  await feedback.showResult(SAVED);
  expect(shown.text).toBe('✓');
});

describe('a button that nobody can see', () => {
  const SOURCE = { tabId: 7, windowId: 3 };
  /** What the browser says about the button. Without it, it can't. */
  function setUp(isOnToolbar?: boolean) {
    const getUserSettings =
      isOnToolbar === undefined ? undefined : async () => ({ isOnToolbar });
    const action = Object.create(browser.action, { getUserSettings: { value: getUserSettings } });
    vi.spyOn(fakeBrowser, 'action', 'get').mockReturnValue(action);
  }
  async function end(result: JobResult, source?: typeof SOURCE) {
    await feedback.showProgress();
    await feedback.showResult(result, source);
  }

  it('opens a window with the reason instead', async () => {
    setUp(false);
    await end(FAILED, SOURCE);
    expect(openClipper.mock.calls).toEqual([
      [{ mode: 'edit', source: SOURCE, error: 'imageFailed' }],
    ]);
    await end({ ok: false, error: 'saveFailed', detail: 'FILE_FAILED' }, SOURCE);
    expect(openClipper).toHaveBeenLastCalledWith({
      mode: 'edit',
      source: SOURCE,
      error: 'saveFailed',
      detail: 'FILE_FAILED',
    });
    // So it is no news in the popup, or when the button is back.
    expect(shown).toEqual(NOTHING);
    expect(await browser.storage.session.get()).toEqual({});
  });

  it.each([
    ['is on the toolbar', true, SOURCE],
    ['may be there, as the browser cannot say', undefined, SOURCE],
    ['is not needed, as the popup has shown the reason', false, undefined],
  ])('opens nothing if it %s', async (_why, isOnToolbar, source) => {
    setUp(isOnToolbar);
    await end(FAILED, source);
    expect(openClipper).not.toHaveBeenCalled();
    expect(shown).toEqual(REASON);
  });

  it.each([SAVED, CANCELLED])('opens nothing without a failure', async (result) => {
    setUp(false);
    await end(result, SOURCE);
    expect(openClipper).not.toHaveBeenCalled();
  });

  it('keeps the error if there can be no window', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setUp(false);
    openClipper.mockRejectedValueOnce(new Error('No window'));
    await end(FAILED, SOURCE);
    expect(shown).toEqual(REASON);
  });
});
