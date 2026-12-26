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
import { messageBus } from './message-bus';

const RUN = {
  target: 'background',
  type: 'run',
  request: { action: 'bookmark', source: { tabId: 7, windowId: 3 }, title: 'Name', tags: [] },
};

const { downloads, contextMenus } = fakeBrowser;
let badge: string[];
let menu: string[];
/** How often the menu was built. */
let builds: number;
beforeEach(() => {
  fakeBrowser.reset();
  vi.resetModules();
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  const tab = { id: 7, windowId: 3, active: false, incognito: false, url: 'https://e.com/', title: 'Tab' };
  vi.spyOn(browser.tabs, 'get').mockImplementation((async () => tab) as never);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(browser.runtime.onConnect, 'addListener').mockImplementation(() => {});
  vi.spyOn(browser.runtime, 'setUninstallURL').mockImplementation((async () => {}) as never);
  vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
  badge = [];
  vi.spyOn(browser.action, 'setBadgeText').mockImplementation((async ({ text }: { text: string }) => {
    if (text !== badge.at(-1)) badge.push(text);
  }) as never);
  vi.spyOn(browser.action, 'setBadgeBackgroundColor').mockImplementation((async () => {}) as never);
  vi.spyOn(browser.action, 'setTitle').mockImplementation((async () => {}) as never);
  menu = [];
  builds = 0;
  const clicked: ((info: object, tab?: object) => void)[] = [];
  Object.assign(fakeBrowser, {
    contextMenus: {
      removeAll: async () => {
        builds++;
        menu = [];
      },
      create: ({ id }: { id: string }, done: () => void) => {
        menu.push(id);
        done();
      },
      // Chrome says it like this if there is no such item.
      update: (id: string, _changes: object, done: () => void) => {
        const lastError = menu.includes(id) ? undefined : { message: `Cannot find menu item ${id}` };
        Object.assign(fakeBrowser.runtime, { lastError });
        done();
        Object.assign(fakeBrowser.runtime, { lastError: undefined });
      },
      onClicked: {
        addListener: (listener: (typeof clicked)[0]) => clicked.push(listener),
        trigger: (info: object, tab?: object) => clicked.forEach((listener) => listener(info, tab)),
      },
    },
  });
});
afterEach(async () => {
  // The button and the menu are brought up to date without anybody waiting for it.
  await new Promise((resolve) => setTimeout(resolve, 10));
  vi.doUnmock('../src/background/jobs');
  Object.assign(fakeBrowser, { downloads, contextMenus });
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

it('starts without a menu, as on an iPhone', async () => {
  Object.assign(fakeBrowser, { contextMenus: undefined });
  const { send } = await startInSafari();
  await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' } as never);
  expect(await send(RUN)).toEqual({ ok: false, error: 'saveFailed' });
});

describe('the menu', () => {
  const ALL = 11;

  it.each<[string, () => Promise<unknown>]>([
    ['installing', () => fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' } as never)],
    ['updating', () => fakeBrowser.runtime.onInstalled.trigger({ reason: 'update' } as never)],
    ['the start of the browser', () => fakeBrowser.runtime.onStartup.trigger()],
  ])('is built after %s', async (_when, happen) => {
    menu = ['selection-html'];
    await startInSafari();
    await happen();
    await vi.waitFor(() => expect(menu).toHaveLength(ALL));
  });

  /** Long enough for all that happens when the background starts. */
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('is not touched when the background starts, as the browser keeps it', async () => {
    menu = ['page-html', 'page-markdown'];
    await browser.storage.sync.set({
      contextMenuHiddenItems: ['selection-html', 'selection-markdown', 'edit'],
    });
    await startInSafari();
    await settled();
    expect(builds).toBe(0);
  });

  it('is built when the background starts if it is gone, as in Chrome after turning the extension off and on', async () => {
    await browser.storage.sync.set({ contextMenuHiddenItems: ['selection-html', 'edit'] });
    await startInSafari();
    await vi.waitFor(() => expect(menu).toHaveLength(ALL - 2));
    expect(builds).toBe(1);
  });

  it('has each item once if it is gone at the moment of installing', async () => {
    await startInSafari();
    await fakeBrowser.runtime.onInstalled.trigger({ reason: 'install' } as never);
    await settled();
    expect(menu).toHaveLength(ALL);
    expect(new Set(menu).size).toBe(ALL);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it('is not built when the background starts if all items are hidden', async () => {
    const { MENU_ITEMS } = await import('../src/shared/menu-items');
    await browser.storage.sync.set({ contextMenuHiddenItems: MENU_ITEMS.map(({ id }) => id) });
    await startInSafari();
    await settled();
    expect(builds).toBe(0);
  });

  it('is left to Firefox, which never loses it', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    await startInSafari();
    await settled();
    vi.unstubAllEnvs();
    expect(builds).toBe(0);
  });

  it('follows the settings', async () => {
    await startInSafari();
    await browser.storage.sync.set({ contextMenuHiddenItems: ['page-html'] });
    await vi.waitFor(() => expect(menu).toHaveLength(ALL - 1));
    await browser.storage.sync.set({ contextMenuHiddenItems: [] });
    await vi.waitFor(() => expect(menu).toHaveLength(ALL));
  });

  /** While the browser calls the listener. */
  let isClicking = false;
  /** Clicks, and returns the requests that jobs were started for. */
  async function click(info: object, tab?: object) {
    const runJob = vi.fn<(request: unknown) => Promise<JobResult>>(async () => ({
      ok: false,
      error: 'restrictedPage',
    }));
    vi.doMock('../src/background/jobs', () => ({ runJob }));
    await startInSafari();
    isClicking = true;
    (browser.contextMenus.onClicked as unknown as { trigger: (...args: unknown[]) => void }).trigger(info, tab);
    isClicking = false;
    await new Promise((resolve) => setTimeout(resolve, 10));
    return runJob.mock.calls.map(([request]) => request);
  }

  it('starts a job, and the toolbar button tells how it ended', async () => {
    const tab = { id: 7, windowId: 3, url: 'https://e.com/' };
    expect(await click({ menuItemId: 'page-bookmark', frameId: 0 }, tab)).toEqual([
      // Without a preview that says what may be wrong with the page
      { action: 'bookmark', source: { tabId: 7, windowId: 3 }, url: 'https://e.com/', unseen: true },
    ]);
    expect(badge).toEqual(['', '…', '!']);
  });

  it.each([
    ['without a tab, as in the popup of the extension', undefined],
    ['on a tab without an ID', { windowId: 3, url: 'https://e.com/' }],
    ['on a tab that is none', { id: -1, windowId: 3, url: 'https://e.com/' }],
  ])('shows a reason for a click %s', async (_what, tab) => {
    expect(await click({ menuItemId: 'selection-html' }, tab)).toEqual([]);
    await vi.waitFor(() => expect(badge.at(-1)).toBe('!'));
    expect(browser.action.setTitle).toHaveBeenLastCalledWith({ title: 'errorRestrictedPage' });
  });

  describe('with a popup or a window for title and tags', () => {
    const TAB = { id: 7, windowId: 3, url: 'https://e.com/', incognito: true };
    const openInstead = vi.fn<(...args: unknown[]) => Promise<JobResult>>();
    const editClicked = vi.fn<(...args: unknown[]) => Promise<JobResult>>();
    beforeEach(() => {
      openInstead.mockReset().mockResolvedValue({ ok: false, error: 'cancelled' });
      editClicked.mockReset().mockResolvedValue({ ok: false, error: 'cancelled' });
      vi.doMock('../src/background/edit-popup', () => ({ editClicked, answerPopups: () => {} }));
      vi.doMock('../src/background/clipper-window', () => ({ openInstead, watchWindows: () => {} }));
    });
    afterEach(() => {
      vi.doUnmock('../src/background/clipper-window');
      vi.doUnmock('../src/background/edit-popup');
      vi.unstubAllEnvs();
    });
    const askFirst = () => browser.storage.sync.set({ contextMenuAskFirst: true });

    it('opens the popup for "Edit and save…", in the click itself, also if the user wants to be asked', async () => {
      await askFirst();
      // Firefox opens no popup once the click is over.
      let inClick = false;
      editClicked.mockImplementation(async () => {
        inClick = isClicking;
        return { ok: false, error: 'cancelled' };
      });
      expect(await click({ menuItemId: 'edit', frameId: 0 }, TAB)).toEqual([]);
      const source = { tabId: 7, windowId: 3, incognito: true };
      expect(editClicked.mock.calls).toEqual([[{ action: 'html', source, url: TAB.url }]]);
      expect(inClick).toBe(true);
      expect(openInstead).not.toHaveBeenCalled();
      // Nothing is saved yet, and nothing has failed.
      expect(badge).toEqual(['', '…', '']);
    });

    const ITEMS = ['page-html', 'page-complete', 'page-screenshot', 'selection-markdown', 'image-save', 'link-bookmark'];
    it.each(ITEMS)('does not open it for %s as long as nobody wants to be asked', async (menuItemId) => {
      expect(await click({ menuItemId, frameId: 0 }, TAB)).toHaveLength(1);
      expect(openInstead).not.toHaveBeenCalled();
    });
    it.each(ITEMS)('opens it for %s if the user wants to be asked', async (menuItemId) => {
      await askFirst();
      expect(await click({ menuItemId, frameId: 0 }, TAB)).toEqual([]);
      expect(openInstead.mock.calls.map(([, mode]) => mode)).toEqual(['confirm']);
    });

    it('does not open it for a PDF, for which Firefox asks itself', async () => {
      vi.stubEnv('BROWSER', 'firefox');
      await askFirst();
      expect(await click({ menuItemId: 'page-complete' }, TAB)).toMatchObject([{ action: 'complete' }]);
      expect(openInstead).not.toHaveBeenCalled();
    });

    it('shows why nothing could be prepared', async () => {
      editClicked.mockResolvedValue({ ok: false, error: 'imageFailed' });
      await click({ menuItemId: 'edit' }, TAB);
      await vi.waitFor(() => expect(badge.at(-1)).toBe('!'));
      expect(browser.action.setTitle).toHaveBeenLastCalledWith({ title: 'errorImageFailed' });
    });
  });

  it('does nothing for a click on an item of another version', async () => {
    const tab = { id: 7, windowId: 3, url: 'https://e.com/' };
    for (const clicked of [tab, undefined])
      expect(await click({ menuItemId: 'page-other' }, clicked)).toEqual([]);
    expect(badge).toEqual(['']);
  });
});

it('shows on the toolbar button how a job of the popup ended, until the popup has', async () => {
  const { send } = await startInSafari();
  expect(await send(RUN)).toEqual({ ok: false, error: 'saveFailed' });
  await vi.waitFor(() => expect(badge).toEqual(['', '…', '!']));
  expect(await send({ target: 'background', type: 'clear-error' })).toBeUndefined();
  await vi.waitFor(() => expect(badge.at(-1)).toBe(''));
});

it('sets the address of the uninstall survey when installed, not when updated', async () => {
  const setUninstallURL = vi.mocked(browser.runtime.setUninstallURL);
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
  expect(runJob).toHaveBeenCalledWith(RUN.request, undefined, { page }, expect.any(AbortSignal));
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
