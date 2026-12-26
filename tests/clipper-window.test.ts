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
import type { PendingClip } from '../src/background/clipper-window';
import { captureFullPage } from '../src/background/screenshots';
import { saveSetting } from '../src/shared/settings';
import type { CapturedPage, ClipRequest } from '../src/shared/types';
import type { Workspace } from '../src/workspace/workspace';

// Has tests of its own, in screenshots.test.ts.
vi.mock('../src/background/screenshots', async (original) => ({
  ...(await original<typeof import('../src/background/screenshots')>()),
  captureFullPage: vi.fn(),
}));

const URL_ = 'https://e.com/secret/page.html';
const PAGE =
  '<html><head><title>Private title</title><meta name="keywords" content="web"></head>' +
  '<body><p>Around</p><div id="pick"><p>Only <b>this</b></p></div><a href="https://other.org/b">B</a></body></html>';
const SHOT = 'data:image/jpeg;base64,U0hPVA==';
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SOURCE = { tabId: 7, windowId: 3, incognito: false };
const { windows } = fakeBrowser;

/** What happened, in order. */
let events: string[];
let workspace: Workspace;
let clipper: typeof import('../src/background/clipper-window');
let removed: (windowId: number) => void;
/** Windows that were closed already. */
const gone = new Set<number>();
const create = vi.fn();

/** The tab, with a page that scripts can be run in. */
function openPage(html = PAGE, tab: object = {}) {
  document.documentElement.innerHTML = html.replace(/^<html>|<\/html>$/g, '');
  const state = { id: 7, windowId: 3, active: true, incognito: false, url: URL_, title: document.title, ...tab };
  vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ ...state })) as never);
  const run = vi.spyOn(browser.scripting, 'executeScript').mockImplementation((async ({
    func,
    args = [],
  }: {
    func: (...args: unknown[]) => unknown;
    args?: unknown[];
  }) => {
    events.push('read');
    const copy = new Function('location', 'args', `return (${func.toString()})(...args)`);
    return [{ frameId: 0, result: await copy({ href: state.url }, args) }];
  }) as never);
  return { state, run };
}

/** What is held in variables is gone when the background starts again. */
async function startBackground() {
  vi.resetModules();
  clipper = await import('../src/background/clipper-window');
  workspace = (await import('../src/workspace/host-inline')).getWorkspace();
  clipper.watchWindows();
}

const stored = async () => JSON.stringify(await browser.storage.session.get());
const tokenOf = (call = 0) =>
  new URL((create.mock.calls[call]![0] as { url: string }).url).search.slice(1);

beforeEach(async () => {
  fakeBrowser.reset();
  events = [];
  gone.clear();
  // jsdom has no object URLs.
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  vi.stubGlobal('fetch', vi.fn(async () => {
    events.push('load');
    return new Response(PNG, { headers: { 'Content-Type': 'image/png' } });
  }));
  vi.spyOn(browser.permissions, 'contains').mockImplementation((async () => true) as never);
  // Everything that saves listens to it.
  vi.spyOn(browser.downloads.onChanged, 'addListener').mockImplementation(() => {});
  vi.spyOn(browser.downloads.onErased, 'addListener').mockImplementation(() => {});
  vi.spyOn(browser.runtime, 'getPlatformInfo').mockImplementation((async () => ({})) as never);
  vi.spyOn(browser.tabs, 'captureVisibleTab').mockImplementation((async () => {
    events.push('capture');
    return SHOT;
  }) as never);
  vi.spyOn(browser.tabs, 'update').mockImplementation((async () => ({})) as never);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  let id = 40;
  create.mockReset().mockImplementation(async () => {
    events.push('open');
    return { id: ++id, tabs: [{ id: id + 100 }] };
  });
  Object.assign(fakeBrowser, {
    windows: {
      WINDOW_ID_NONE: -1,
      create,
      update: vi.fn(async () => ({})),
      get: async (windowId: number) => {
        if (gone.has(windowId)) throw new Error(`No window with id: ${windowId}.`);
        return { id: windowId };
      },
      onRemoved: { addListener: (listener: typeof removed) => (removed = listener) },
    },
  });
  await startBackground();
});
afterEach(() => {
  getSelection()?.removeAllRanges();
  Object.assign(fakeBrowser, { windows });
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const PENDING: PendingClip = { mode: 'edit', source: SOURCE, request: { action: 'html', source: SOURCE } };

describe('the window', () => {
  it('has an address that says nothing but a random token', async () => {
    openPage();
    const pending = await clipper.prepareConfirm({ action: 'html', source: SOURCE, url: URL_ });
    await clipper.openClipper(pending);
    await clipper.openClipper(PENDING);
    const [first, second] = [tokenOf(0), tokenOf(1)];
    expect(first).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(second).not.toBe(first);
    const { url, ...rest } = create.mock.calls[0]![0] as { url: string };
    expect(url).toBe(`${browser.runtime.getURL('/clipper.html' as never)}?${first}`);
    expect(rest).toEqual({ type: 'popup', width: 580, height: 760 });
  });

  it('gets what it was opened for once', async () => {
    const other = { ...PENDING, mode: 'confirm' } as const;
    await clipper.openClipper(PENDING);
    await clipper.openClipper(other);
    // Also if the background was stopped meanwhile
    await startBackground();
    expect(await clipper.takePending(tokenOf(0))).toEqual(PENDING);
    expect(await clipper.takePending(tokenOf(0))).toBeUndefined();
    expect(await clipper.takePending('unknown')).toBeUndefined();
    expect(await clipper.takePending('')).toBeUndefined();
    expect(await clipper.takePending(tokenOf(1))).toEqual(other);
    expect(await browser.storage.session.get()).toEqual({});
  });

  it.each([
    ['firefox', true, true],
    ['firefox', false, undefined],
    // Chrome can't show pages of extensions there.
    ['chrome', true, undefined],
    ['chrome', false, undefined],
  ])('in %s, for a tab in a private window (%s): private %s', async (name, incognito, expected) => {
    vi.stubEnv('BROWSER', name);
    await clipper.openClipper({ ...PENDING, source: { ...SOURCE, incognito } });
    expect((create.mock.calls[0]![0] as { incognito?: boolean }).incognito).toBe(expected);
  });
});

describe('what a window leaves behind', () => {
  const prepare = async (action: 'html' | 'image') => {
    openPage();
    const source = { ...SOURCE, ...(action === 'image' && { targetUrl: 'https://e.com/a.png' }) };
    return clipper.prepareConfirm({ action, source, url: URL_ });
  };

  it.each(['html', 'image'] as const)('is freed if it cannot be opened (%s)', async (action) => {
    const pending = await prepare(action);
    create.mockRejectedValue(new Error('No window'));
    const failure = { code: 'saveFailed', detail: 'No window' };
    await expect(clipper.openClipper(pending)).rejects.toMatchObject(failure);
    expect(await workspace.isIdle()).toBe(true);
    expect(await browser.storage.session.get()).toEqual({});
  });

  it.each(['html', 'image'] as const)('is freed if it is closed before it asks (%s)', async (action) => {
    await clipper.openClipper(await prepare(action));
    removed(12);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await workspace.isIdle()).toBe(false);
    removed(41);
    await vi.waitFor(async () => expect(await workspace.isIdle()).toBe(true));
    expect(await browser.storage.session.get()).toEqual({});
  });

  it.each(['html', 'image', 'reason'] as const)(
    'is freed if it is closed before the browser says that it is open (%s)',
    async (what) => {
      const pending = what === 'reason' ? { ...PENDING, error: 'saveFailed' as const } : await prepare(what);
      create.mockImplementation(async () => {
        gone.add(41);
        removed(41);
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { id: 41, tabs: [{ id: 141 }] };
      });
      await clipper.openClipper(pending);
      await vi.waitFor(async () => expect(await browser.storage.session.get()).toEqual({}));
      expect(await workspace.isIdle()).toBe(true);
    },
  );

  it('is freed if it is closed while it fetches its content', async () => {
    await clipper.openClipper(await prepare('html'));
    await clipper.takePending(tokenOf());
    removed(41);
    await vi.waitFor(async () => expect(await workspace.isIdle()).toBe(true));
  });

  it.each(['html', 'image'] as const)('is given up after 5 minutes if it never asks (%s)', async (action) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const preparing = prepare(action);
    await vi.advanceTimersByTimeAsync(5_000);
    await clipper.openClipper(await preparing);
    await vi.advanceTimersByTimeAsync(290_000);
    expect(await workspace.isIdle()).toBe(false);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(await workspace.isIdle()).toBe(true);
    // The rest goes as soon as the background starts again.
    await browser.storage.session.set({ lastError: 'imageFailed' });
    await clipper.openClipper(PENDING);
    await startBackground();
    await vi.waitFor(async () => expect(await stored()).not.toContain(tokenOf(0)));
    expect(await clipper.takePending(tokenOf(1))).toEqual(PENDING);
    expect(await browser.storage.session.get()).toEqual({ lastError: 'imageFailed' });
  });
});

describe('asking first', () => {
  const ask = async (request: Partial<ClipRequest>) => {
    const pending = await clipper.prepareConfirm({ action: 'html', source: SOURCE, url: URL_, ...request });
    await clipper.openClipper(pending);
    return pending;
  };
  const pageOf = ({ request }: PendingClip) => workspace.getPage(request!.captured!.id);

  it.each([
    ['html', true, ['read', 'capture', 'open']],
    ['html', false, ['read', 'open']],
    ['markdown', true, ['read', 'open']],
    ['bookmark', true, ['read', 'capture', 'open']],
  ] as const)('reads the page before the window opens (%s, picture: %s)', async (action, embed, order) => {
    await saveSetting('enableScreenshotEmbedding', embed);
    openPage();
    const pending = await ask({ action, content: 'simplified' });
    expect(events).toEqual(order);
    expect(pending).toEqual({
      mode: 'confirm',
      source: SOURCE,
      request: {
        action,
        content: 'simplified',
        source: SOURCE,
        captured: { id: expect.any(String), kind: 'page' },
      },
    });
    const page = await pageOf(pending);
    expect(page).toMatchObject({ url: URL_, title: 'Private title' });
    expect(page.html).toContain('Around');
    expect(page.screenshot).toBe(order.includes('capture' as never) ? SHOT : undefined);
  });

  it('reads the selection in the frame that was clicked', async () => {
    const { run } = openPage();
    getSelection()!.selectAllChildren(document.getElementById('pick')!);
    const pending = await ask({ action: 'markdown', content: 'selection', source: { ...SOURCE, frameId: 4 } });
    expect(run.mock.calls[0]![0].target).toEqual({ tabId: 7, frameIds: [4] });
    expect((await pageOf(pending)).selectionHtml).toBe('<p>Only <b>this</b></p>');
  });

  it('still gets a bookmark of a protected page', async () => {
    openPage().run.mockRejectedValue(new Error('Cannot access contents of the page'));
    const pending = await ask({ action: 'bookmark' });
    expect(await pageOf(pending)).toEqual({ url: URL_, title: 'Private title', html: '', screenshot: SHOT });
  });

  it('takes a screenshot, with the tags it will have', async () => {
    openPage();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 0, 2) });
    vi.stubGlobal('createImageBitmap', async () => ({ width: 1, height: 1, close() {} }));
    workspace.encodeScreenshot = async () =>
      workspace.putFile({ base64: 'QUI=', mime: 'image/png', extension: 'png' });
    const pending = await ask({ action: 'screenshot' });
    expect(events).toEqual(['read', 'capture', 'open']);
    expect(pending.request).toEqual({
      action: 'screenshot',
      source: SOURCE,
      captured: { id: expect.any(String), kind: 'file' },
      title: 'Private title',
      tags: ['screenshot', 'e.com', '20260102'],
    });
    // The page was only needed for its name.
    await workspace.release(pending.request!.captured!.id);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('captures the whole page', async () => {
    openPage();
    vi.mocked(captureFullPage).mockImplementation(async (_source, to) => {
      events.push('capture');
      return to.putPage({ html: '', url: '', title: '' });
    });
    workspace.finishStitch = async (id) => {
      await workspace.release(id);
      return workspace.putFile({ base64: 'QUI=', mime: 'image/png', extension: 'png' });
    };
    const { request } = await ask({ action: 'fullScreenshot' });
    expect(events).toEqual(['read', 'capture', 'open']);
    expect(await workspace.getFile(request!.captured!.id)).toMatchObject({ base64: 'QUI=' });
  });

  it('captures the complete page, and has the page to show as well', async () => {
    openPage();
    const saveAsMHTML = (_target: object, done: (mhtml: Blob) => void) => {
      events.push('capture');
      done(new Blob(['MHTML']));
    };
    Object.assign(fakeBrowser, { pageCapture: { saveAsMHTML } });
    const { request, page } = await ask({ action: 'complete' });
    expect(events).toEqual(['read', 'capture', 'open']);
    expect(request).toMatchObject({ captured: { kind: 'file' }, title: 'Private title', tags: [] });
    expect(await workspace.getFile(request!.captured!.id)).toMatchObject({ extension: 'mhtml' });
    expect((await workspace.getPage(page!)).html).toContain('Around');
  });

  it('loads an image before, and does not store where it was', async () => {
    openPage();
    for (const targetUrl of ['https://e.com/A%20shelf.png', `data:image/png;base64,${'iVBORw0KGgo'.repeat(1000)}`]) {
      const { request } = await ask({ action: 'image', source: { ...SOURCE, frameId: 4, targetUrl } });
      expect(events.at(-2)).toBe('load');
      expect(request).toEqual({
        action: 'image',
        source: SOURCE,
        captured: { id: expect.any(String), kind: 'file' },
        title: targetUrl.startsWith('data:') ? 'Private title' : 'A shelf',
        tags: [],
      });
      expect(await workspace.getFile(request!.captured!.id)).toMatchObject({ extension: 'png' });
    }
    expect(await stored()).not.toMatch(/iVBOR|shelf\.png/);
  });

  it('only has the address of an image on disk, as nothing can load it', async () => {
    vi.spyOn(browser.extension, 'isAllowedFileSchemeAccess').mockResolvedValue(true as never);
    openPage(PAGE, { url: 'file:///a/page.html' });
    const source = { ...SOURCE, targetUrl: 'file:///a/b.png' };
    const pending = await ask({ action: 'image', source, url: 'file:///a/page.html' });
    expect(pending.request).toMatchObject({ source, title: 'b', captured: { kind: 'page' } });
    expect(await pageOf(pending)).toMatchObject({ url: 'file:///a/page.html', html: '' });
    // Checked before the window opens
    const other = { ...SOURCE, targetUrl: 'file:///a/passwd' };
    await expect(ask({ action: 'image', source: other, url: undefined })).rejects.toThrow('imageFailed');
    expect(create).toHaveBeenCalledTimes(1);
  });

  it('keeps the address of a link out of the storage, as it can be very long', async () => {
    openPage();
    const targetUrl = `https://other.org/b?${'x'.repeat(100_000)}`;
    const pending = await ask({ action: 'linkBookmark', source: { ...SOURCE, targetUrl, linkText: 'The  link' } });
    expect(await pageOf(pending)).toEqual({ url: targetUrl, title: 'The link', html: '' });
    expect((await stored()).length).toBeLessThan(1000);
  });

  it('stores nothing of the page but the name of a file', async () => {
    openPage();
    for (const action of ['html', 'markdown', 'bookmark'] as const) await ask({ action });
    expect(await stored()).not.toMatch(/Around|Private|secret|U0hPVA/);
  });

  it.each([
    ['the page is another one by now', { url: 'https://e.com/before' }, 'tabChanged'],
    ['nothing is selected', { content: 'selection' }, 'convertFailed'],
    ['the image is not there', { action: 'image', source: { ...SOURCE, targetUrl: 'ftp://e.com/a' } }, 'imageFailed'],
  ] as const)('opens nothing and keeps nothing if %s', async (_why, request, reason) => {
    openPage();
    const all = { action: 'html', source: SOURCE, url: URL_, ...request } as ClipRequest;
    expect(await clipper.openInstead(all, 'confirm')).toEqual({ ok: false, error: reason });
    expect(create).not.toHaveBeenCalled();
    expect(await workspace.isIdle()).toBe(true);
    expect(await browser.storage.session.get()).toEqual({});
  });

  it('does not report a failure once the window is open, nor success', async () => {
    openPage();
    const request = { action: 'html', source: SOURCE, url: URL_ } as const;
    expect(await clipper.openInstead(request, 'confirm')).toEqual({ ok: false, error: 'cancelled' });
    expect(create).toHaveBeenCalledTimes(1);
  });
});

describe('editing', () => {
  const REQUEST: ClipRequest = { action: 'html', source: SOURCE, url: URL_ };
  const pageOf = async (request: ClipRequest): Promise<CapturedPage> =>
    workspace.getPage((await clipper.prepareEdit(request)).request!.captured!.id);

  it('has the whole page with its picture, read before the window opens', async () => {
    openPage();
    getSelection()!.selectAllChildren(document.getElementById('pick')!);
    expect(await clipper.openInstead(REQUEST, 'edit')).toEqual({ ok: false, error: 'cancelled' });
    expect(events).toEqual(['read', 'capture', 'open']);
    const pending = await clipper.takePending(tokenOf());
    expect(pending).toMatchObject({ mode: 'edit', source: SOURCE, request: { captured: { kind: 'page' } } });
    const page = await workspace.getPage(pending!.request!.captured!.id);
    expect(page).toMatchObject({ url: URL_, title: 'Private title', screenshot: SHOT });
    expect(page.selectionHtml).toBeUndefined();
  });

  it('has what is selected if that was clicked, also in a text field', async () => {
    const source = { ...SOURCE, frameId: 0 };
    openPage();
    getSelection()!.selectAllChildren(document.getElementById('pick')!);
    expect((await pageOf({ ...REQUEST, source })).selectionHtml).toBe('<p>Only <b>this</b></p>');
    openPage('<html><body><textarea>One two three</textarea></body></html>');
    const field = document.querySelector('textarea')!;
    field.focus();
    field.setSelectionRange(4, 7);
    expect((await pageOf({ ...REQUEST, source })).selectionHtml).toBe('<p>two</p>');
    // Nothing is selected any more. The page is of use as well.
    field.setSelectionRange(0, 0);
    expect(await pageOf({ ...REQUEST, source })).toMatchObject({ url: URL_, selectionHtml: undefined });
  });

  it.each([
    ['cannot be read', () => Promise.reject(new Error('This page cannot be scripted'))],
    ['is still loading after 5 seconds', () => new Promise(() => {})],
  ])('leaves it to the window if the page %s', async (_why, read) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    openPage().run.mockImplementation(read as never);
    const preparing = clipper.prepareEdit(REQUEST);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await preparing).toEqual({ mode: 'edit', source: SOURCE, request: REQUEST });
    expect(await workspace.isIdle()).toBe(true);
  });

  it('does without a picture if the browser does not finish it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    openPage();
    vi.mocked(browser.tabs.captureVisibleTab).mockImplementation((() => new Promise(() => {})) as never);
    const preparing = clipper.prepareEdit(REQUEST);
    await vi.advanceTimersByTimeAsync(6_000);
    const { request } = await preparing;
    expect(await workspace.getPage(request!.captured!.id)).toMatchObject({
      title: 'Private title',
      screenshot: undefined,
    });
  });

  it('opens nothing for another page that came since the click', async () => {
    openPage(PAGE, { url: 'https://e.com/next' });
    expect(await clipper.openInstead(REQUEST, 'edit')).toEqual({ ok: false, error: 'tabChanged' });
    expect(create).not.toHaveBeenCalled();
    expect(await workspace.isIdle()).toBe(true);
  });

  it('opens nothing for a page that is gone', async () => {
    const page = openPage();
    page.run.mockImplementation((async () => {
      page.state.url = 'https://e.com/next';
      throw new Error('Frame with ID 0 was removed.');
    }) as never);
    expect(await clipper.openInstead(REQUEST, 'edit')).toEqual({ ok: false, error: 'tabChanged' });
    expect(create).not.toHaveBeenCalled();
  });
});

describe('a window with a reason', () => {
  const reason = (error: PendingClip['error']) => clipper.openClipper({ mode: 'edit', source: SOURCE, error });
  const addressOf = (token: string) => `${browser.runtime.getURL('/clipper.html' as never)}?${token}`;

  it('is there once, and shows the last one', async () => {
    await reason('imageFailed');
    const first = tokenOf();
    expect(await clipper.takePending(first)).toMatchObject({ error: 'imageFailed' });
    await startBackground();
    await reason('tabChanged');
    expect(create).toHaveBeenCalledTimes(1);
    const [tabId, { url }] = vi.mocked(browser.tabs.update).mock.calls[0] as unknown as [number, { url: string }];
    expect(tabId).toBe(141);
    const second = new URL(url).search.slice(1);
    expect(url).toBe(addressOf(second));
    expect(second).not.toBe(first);
    expect(browser.windows.update).toHaveBeenCalledWith(41, { focused: true });
    expect(await clipper.takePending(second)).toMatchObject({ error: 'tabChanged' });
  });

  it('is opened again once it was closed', async () => {
    await reason('imageFailed');
    removed(41);
    await vi.waitFor(async () => expect(await browser.storage.session.get()).toEqual({}));
    await reason('tabChanged');
    expect(create).toHaveBeenCalledTimes(2);
    // Closed without the background knowing
    vi.mocked(browser.tabs.update).mockRejectedValueOnce(new Error('No tab with id: 142.'));
    await reason('saveFailed');
    expect(create).toHaveBeenCalledTimes(3);
  });

  it('is never one in which somebody is typing', async () => {
    await clipper.openClipper(PENDING);
    await reason('imageFailed');
    expect(create).toHaveBeenCalledTimes(2);
    expect(browser.tabs.update).not.toHaveBeenCalled();
  });
});
