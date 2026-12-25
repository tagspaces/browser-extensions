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

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { messageBus } from './message-bus';

const RUN = {
  target: 'background',
  type: 'run',
  request: { action: 'bookmark', source: { tabId: 7, windowId: 3 }, title: 'Name', tags: [] },
};

const original = fakeBrowser.downloads;
beforeEach(() => {
  fakeBrowser.reset();
  vi.resetModules();
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  const tab = { id: 7, windowId: 3, active: false, incognito: false, url: 'https://e.com/', title: 'Tab' };
  vi.spyOn(browser.tabs, 'get').mockImplementation((async () => tab) as never);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  Object.assign(fakeBrowser, { downloads: original });
  vi.restoreAllMocks();
});

/** The background as in Safari, where extensions cannot download anything. */
async function startInSafari() {
  Object.assign(fakeBrowser, { downloads: undefined });
  const { default: background } = await import('../src/entrypoints/background');
  const bus = messageBus();
  bus.open(() => void background.main());
  return bus;
}

it('starts in Safari, where saving fails', async () => {
  const { send } = await startInSafari();
  expect(await send(RUN)).toEqual({ ok: false, error: 'saveFailed' });
});

it('runs jobs only for the extension itself, and leaves other messages alone', async () => {
  const { send } = await startInSafari();
  const injected = { id: browser.runtime.id, url: 'https://e.com/' };
  expect(await send(RUN, injected)).toBeUndefined();
  expect(await send({ target: 'background', type: 'something else' })).toBeUndefined();
});

it('sets the address of the uninstall survey when installed, not when updated', async () => {
  const setUninstallURL = vi
    .spyOn(browser.runtime, 'setUninstallURL')
    .mockImplementation((async () => {}) as never);
  await startInSafari();
  await fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' } as never);
  expect(setUninstallURL).not.toHaveBeenCalled();
  await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' } as never);
  expect(setUninstallURL).toHaveBeenCalledWith('https://www.tagspaces.org/uninstallsurvey/');
});

it('hands the page in the message on to the job', async () => {
  const runJob = vi.fn(async () => ({ ok: true, fileName: 'Name.html' }));
  vi.doMock('../src/background/jobs', () => ({ runJob }));
  const { send } = await startInSafari();
  vi.doUnmock('../src/background/jobs');
  const page = { html: '<p>x</p>', url: 'https://e.com/', title: 'T' };
  expect(await send({ ...RUN, page })).toEqual({ ok: true, fileName: 'Name.html' });
  expect(runJob).toHaveBeenCalledWith(RUN.request, undefined, page, expect.any(AbortSignal));
});

it('tells a job that another one replaces it', async () => {
  const jobs: { signal: AbortSignal; end(): void }[] = [];
  const runJob = vi.fn(
    (_request: unknown, _parts: unknown, _page: unknown, signal: AbortSignal) =>
      new Promise((resolve) => jobs.push({ signal, end: () => resolve({ ok: true, fileName: 'a' }) })),
  );
  vi.doMock('../src/background/jobs', () => ({ runJob }));
  const { send } = await startInSafari();
  vi.doUnmock('../src/background/jobs');
  const answers = [
    send({ ...RUN, id: 'one' }),
    send({ ...RUN, id: 'other' }),
    send({ ...RUN, id: 'two', replaces: 'one' }),
    send({ ...RUN, id: 'three', replaces: 'unknown' }),
  ];
  await vi.waitFor(() => expect(jobs).toHaveLength(4));
  expect(jobs.map(({ signal }) => signal.aborted)).toEqual([true, false, false, false]);
  for (const { end } of jobs) end();
  expect(await Promise.all(answers)).toHaveLength(4);
});
