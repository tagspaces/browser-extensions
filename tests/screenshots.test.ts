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
import type { ClipError, ClipSource } from '../src/shared/types';
import type { Workspace } from '../src/workspace/workspace';

const SOURCE: ClipSource = { tabId: 7, windowId: 3 };
const PNG = { format: 'png' } as const;
const QUOTA = 'This request exceeds the MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND quota.';

let screenshots: typeof import('../src/background/screenshots');
/** What happened, in order. */
let log: string[];
/** The tabs, by their ID. Those without `url` are closed. */
let tabs: Record<number, { windowId: number; active: boolean; url?: string }>;
/** What the page in the tab looks like, and where it is scrolled to. */
let layout: { width: number; view: number; height: number; dpr: number; x: number; y: number };
/** The elements that are changed at the moment, and how. */
let changed: Map<string, object>;
/** The ends of the ports to the page. */
let endPort: (() => void)[];

/** Runs in the page before each script there. */
let beforeScript: () => void;
/** The page's own address, and how many pages its tab has been to. */
let address: string;
let entries: number;

const run = (func: (...args: unknown[]) => unknown, args: unknown[]) => {
  const page = { runtime: { onConnect: { addListener, removeListener: () => {} } } };
  // From its text, as the browser does it.
  return new Function(
    'chrome', 'location', 'history', 'args', `return (${func.toString()})(...args)`,
  )(page, { href: address }, { length: entries }, args);
};
/** The page changes its own address, as endless articles do. */
const rewrite = (url: string) => void (address = tabs[7]!.url = url);
/** The tab goes to another page, which knows nothing of the capture. */
function goOn() {
  rewrite('https://e.com/next');
  delete (globalThis as { tagSpacesCapture?: object }).tagSpacesCapture;
}
let connected: ((port: object) => void)[];
const addListener = (listener: (port: object) => void) => void connected.push(listener);

const captureTab = () => vi.mocked(browser.tabs.captureVisibleTab as unknown as (windowId: number) => Promise<string>);

const workspace = () => {
  const held = new Set<string>();
  return {
    held,
    beginStitch: vi.fn<(size: object) => Promise<string>>(async () => {
      held.add('stitch');
      return 'stitch';
    }),
    addTile: vi.fn(async (_id: string, _dataUrl: string, y: number) => void log.push(`tile ${y}`)),
    release: vi.fn(async (id: string) => void held.delete(id)),
  };
};
const fullPage = (parts = workspace(), url = 'https://e.com/a') =>
  screenshots.captureFullPage(SOURCE, parts as unknown as Workspace, url);

const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (error: ClipError) => error.code ?? error,
  );
/** Lets all waiting pass at once. */
async function hurry<T>(work: Promise<T>): Promise<T> {
  work.catch(() => {});
  await vi.runAllTimersAsync();
  return work;
}
/** Lets time pass until this has happened, and no further. */
async function until(entry: string): Promise<void> {
  while (!log.includes(entry)) await vi.advanceTimersByTimeAsync(10);
}
const pageIsRestored = () => {
  expect(changed).toEqual(new Map());
  expect([layout.x, layout.y]).toEqual([5, 340]);
};

beforeEach(async () => {
  vi.useFakeTimers();
  fakeBrowser.reset();
  // The time of the last capture is kept in the module.
  vi.resetModules();
  screenshots = await import('../src/background/screenshots');
  log = [];
  connected = [];
  endPort = [];
  changed = new Map();
  beforeScript = () => {};
  address = 'https://e.com/a';
  entries = 3;
  tabs = {
    7: { windowId: 3, active: true, url: 'https://e.com/a' },
    8: { windowId: 4, active: true, url: 'https://e.com/b' },
  };
  layout = { width: 1000, view: 500, height: 1700, dpr: 1, x: 5, y: 340 };

  document.body.innerHTML =
    '<header id="bar" style="position: fixed"></header><h2 id="heading" style="position: sticky"></h2><p id="text"></p>';
  const root = document.documentElement;
  for (const [name, read] of Object.entries({
    clientWidth: () => layout.width,
    clientHeight: () => layout.view,
    scrollHeight: () => layout.height,
  }))
    Object.defineProperty(root, name, { configurable: true, get: read });
  Object.defineProperty(document, 'scrollingElement', { configurable: true, value: root });
  Object.defineProperties(globalThis, {
    scrollX: { configurable: true, get: () => layout.x },
    scrollY: { configurable: true, get: () => layout.y },
    devicePixelRatio: { configurable: true, get: () => layout.dpr },
  });
  vi.stubGlobal('scrollTo', ({ left, top }: { left: number; top: number }) => {
    layout.x = left;
    layout.y = Math.min(top, Math.max(0, layout.height - layout.view));
  });
  Element.prototype.animate = function (this: Element, change: object) {
    changed.set(this.id, change);
    return { pause() {}, cancel: () => void changed.delete(this.id) } as unknown as Animation;
  } as never;

  vi.spyOn(browser.permissions, 'contains').mockImplementation((async () => true) as never);
  vi.spyOn(browser.tabs, 'get').mockImplementation((async (id: number) => {
    const tab = tabs[id];
    if (!tab?.url) throw new Error(`No tab with id: ${id}.`);
    return { id, ...tab };
  }) as never);
  vi.spyOn(browser.tabs, 'captureVisibleTab').mockImplementation((async (windowId: number) => {
    log.push(`capture ${windowId} at ${performance.now()}`);
    return `picture ${layout.y} without ${[...changed.keys()]}`;
  }) as never);
  browser.tabs.connect = ((id: number) => {
    const ends: (() => void)[] = [];
    const port = { onDisconnect: { addListener: (end: () => void) => void ends.push(end) } };
    for (const listener of connected.splice(0)) listener(port);
    const end = () => ends.splice(0).forEach((each) => each());
    endPort.push(end);
    log.push(`connect ${id}`);
    // The page would only notice some time after the job, so it must not depend on this.
    return { disconnect() {}, onDisconnect: { addListener() {} } };
  }) as never;
  vi.spyOn(browser.scripting, 'executeScript').mockImplementation((async ({
    func,
    args = [],
  }: {
    func: (...args: unknown[]) => unknown;
    args?: unknown[];
  }) => {
    beforeScript();
    return [{ frameId: 0, result: run(func, args) ?? null }];
  }) as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the visible area', () => {
  it('is captured in the window that the tab is in now', async () => {
    tabs[7]!.windowId = 9;
    const options = { format: 'jpeg', quality: 70 } as const;
    expect(await hurry(screenshots.captureVisible(SOURCE, options))).toContain('picture');
    expect(vi.mocked(browser.tabs.captureVisibleTab).mock.calls).toEqual([[9, options]]);
  });

  it('is captured at most every 600 ms, also for several tabs at once', async () => {
    const sources = [SOURCE, { tabId: 8, windowId: 4 }, SOURCE];
    await hurry(Promise.all(sources.map((source) => screenshots.captureVisible(source, PNG))));
    const times = log.map((entry) => Number(entry.split(' at ')[1]));
    expect(times).toHaveLength(3);
    expect(times[1]! - times[0]!).toBeGreaterThanOrEqual(600);
    expect(times[2]! - times[1]!).toBeGreaterThanOrEqual(600);
  });

  it.each([
    [3, 'done'],
    [4, 'captureFailed'],
  ])('is tried again 1 s later if Chrome says it was too often (%i times)', async (failures, expected) => {
    const times: number[] = [];
    const real = captureTab().getMockImplementation()!;
    captureTab().mockImplementation(async (windowId) => {
      times.push(performance.now());
      if (times.length <= failures) throw new Error(QUOTA);
      return real(windowId);
    });
    expect(await hurry(codeOf(screenshots.captureVisible(SOURCE, PNG)))).toBe(expected);
    expect(times).toHaveLength(4);
    for (const [index, time] of times.slice(1).entries())
      expect(time - times[index]!).toBeGreaterThanOrEqual(1000);
  });

  it('is not tried again after another error', async () => {
    captureTab().mockRejectedValue(new Error('Failed to capture tab: image readback failed'));
    expect(await hurry(codeOf(screenshots.captureVisible(SOURCE, PNG)))).toBe('captureFailed');
    expect(captureTab()).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another tab is on screen', () => (tabs[7]!.active = false)],
    ['the tab went on', () => (tabs[7]!.url = 'https://e.com/next')],
    ['the tab was closed', () => delete tabs[7]],
  ])('is of no other page: %s', async (_, change) => {
    // Before, while waiting for the turn
    const first = screenshots.captureVisible({ tabId: 8, windowId: 4 }, PNG);
    const waiting = codeOf(screenshots.captureVisible(SOURCE, PNG));
    await first;
    const before = structuredClone(tabs[7]);
    change();
    expect(await hurry(waiting)).toBe('tabChanged');
    expect(captureTab()).toHaveBeenCalledTimes(1);
    // Just before Chrome took it
    tabs[7] = before!;
    captureTab().mockImplementation(async () => {
      change();
      return 'another page';
    });
    expect(await hurry(codeOf(screenshots.captureVisible(SOURCE, PNG)))).toBe('tabChanged');
  });

  it('does not wait for ever, nor keep others from their turn', async () => {
    captureTab().mockImplementationOnce(() => new Promise(() => {}));
    const stuck = codeOf(screenshots.captureVisible(SOURCE, PNG));
    const next = codeOf(screenshots.captureVisible({ tabId: 8, windowId: 4 }, PNG));
    await vi.advanceTimersByTimeAsync(29_000);
    expect(log).toEqual([]);
    expect(await hurry(Promise.all([stuck, next]))).toEqual(['captureFailed', 'done']);
  });
});

describe('the whole page', () => {
  it('is captured screen by screen, and each picture is handed over at once', async () => {
    const parts = workspace();
    expect(await hurry(fullPage(parts))).toBe('stitch');
    expect(parts.beginStitch.mock.calls).toEqual([[{ width: 1000, height: 1700, dpr: 1 }]]);
    expect(log.map((entry) => entry.split(' at ')[0])).toEqual([
      'connect 7', 'capture 3', 'tile 0', 'capture 3', 'tile 500', 'capture 3', 'tile 1000', 'capture 3', 'tile 1200',
    ]);
    // Fixed elements are only in the first, and sticky ones always where they belong.
    expect(parts.addTile.mock.calls.map(([, picture]) => picture)).toEqual([
      'picture 0 without heading',
      'picture 500 without heading,bar',
      'picture 1000 without heading,bar',
      'picture 1200 without heading,bar',
    ]);
    expect(parts.held).toEqual(new Set(['stitch']));
    pageIsRestored();
  });

  it('gets 250 ms to settle after each scrolling, and again after something was hidden', async () => {
    const scrolled: number[] = [];
    const scroll = globalThis.scrollTo as unknown as (to: object) => void;
    vi.stubGlobal('scrollTo', (to: object) => {
      scrolled.push(performance.now());
      scroll(to);
    });
    await hurry(fullPage());
    const captures = log.flatMap((entry) => entry.split(' at ')[1] ?? []).map(Number);
    const waited = captures.map((time, index) => time - scrolled[index]!);
    expect(waited[0]).toBeGreaterThanOrEqual(500);
    expect(waited[1]).toBeGreaterThanOrEqual(500);
    expect(waited[2]).toBeGreaterThanOrEqual(250);
  });

  it('hides what only becomes fixed while scrolling', async () => {
    const text = document.getElementById('text')!;
    beforeScript = () => void (text.style.position = layout.y >= 1000 && layout.y < 1700 ? 'fixed' : '');
    const parts = workspace();
    await hurry(fullPage(parts));
    expect(parts.addTile.mock.calls[2]![1]).toBe('picture 1000 without heading,bar,text');
    pageIsRestored();
  });

  it('is only the visible area if the page cannot be scrolled', async () => {
    vi.stubGlobal('scrollTo', () => (layout.y = 0));
    const parts = workspace();
    await hurry(fullPage(parts));
    expect(parts.addTile).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['grows', 100_000, ['tile 0', 'tile 500', 'tile 1000', 'tile 1500']],
    ['shrinks', 900, ['tile 0', 'tile 400']],
  ])('has the height it had at first, or less, if the page %s', async (_, height, tiles) => {
    const parts = workspace();
    parts.addTile.mockImplementationOnce(async () => {
      log.push('tile 0');
      layout.height = height;
    });
    await hurry(fullPage(parts));
    expect(log.filter((entry) => entry.startsWith('tile'))).toEqual(tiles);
  });

  it('overlaps by a pixel if the zoom could leave a gap', async () => {
    layout.dpr = 1.1;
    await hurry(fullPage());
    expect(log.filter((entry) => entry.startsWith('tile'))).toEqual([
      'tile 0', 'tile 499', 'tile 998', 'tile 1200',
    ]);
  });

  it('may be a bit too far down with such a zoom, as the browser only stops at whole pixels', async () => {
    layout.dpr = 1.25;
    const scroll = globalThis.scrollTo as unknown as (to: object) => void;
    const asked: number[] = [];
    vi.stubGlobal('scrollTo', (to: { top: number }) => {
      if (to.top !== 340) asked.push(to.top);
      scroll({ ...to, top: to.top === 340 ? 340 : Math.round(to.top * 1.25) / 1.25 });
    });
    await hurry(fullPage());
    expect(log.filter((entry) => entry.startsWith('tile'))).toEqual([
      'tile 0', 'tile 499.2', 'tile 998.4', 'tile 1200',
    ]);
    // Nothing was asked for twice.
    expect(asked).toHaveLength(4);
  });

  it('is given up if the page never holds still', async () => {
    layout.height = 60_000;
    const scroll = globalThis.scrollTo as unknown as (to: object) => void;
    let y = 0;
    vi.stubGlobal('scrollTo', (to: { top: number }) => scroll(to.top === 340 ? to : { left: 0, top: y++ }));
    const parts = workspace();
    expect(await hurry(codeOf(fullPage(parts)))).toBe('captureFailed');
    expect(captureTab().mock.calls.length).toBeLessThanOrEqual(251);
    expect(parts.held.size).toBe(0);
  });

  it('counts its screens as they are taken', async () => {
    Object.assign(layout, { dpr: 1.1, view: 200, height: 200 + 249 * 199 });
    const parts = workspace();
    parts.beginStitch.mockRejectedValue(new Error('Asked for'));
    expect(await hurry(codeOf(fullPage(parts)))).toBe('captureFailed');
    layout.height++;
    expect(await hurry(codeOf(fullPage(parts)))).toBe('tooLarge');
  });

  it('is measured right if the browser does not say what scrolls', async () => {
    // Without a doctype, and with overflow-x on both html and body
    Object.defineProperty(document, 'scrollingElement', { configurable: true, value: null });
    vi.stubGlobal('visualViewport', { width: 985, height: 500, scale: 1 });
    Object.defineProperty(document.documentElement, 'clientHeight', { configurable: true, value: 1700 });
    const parts = workspace();
    await hurry(fullPage(parts));
    expect(parts.beginStitch.mock.calls).toEqual([[{ width: 985, height: 1700, dpr: 1 }]]);
    expect(parts.addTile).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['auto', '', '', false],
    ['scroll', '', '', false],
    ['hidden', '', '', false],
    ['clip', '', '', true],
    // This is what scrolls the window.
    ['', 'auto', '', true],
    // But not if html has its own.
    ['', 'auto', 'hidden', false],
  ])('leaves sticky elements alone that stick to something inside the page (%s, body %s, html %s)', async (main, body, html, moved) => {
    document.body.innerHTML = `<main style="overflow-y: ${main}"><div><b id="cell" style="position: sticky"></b></div></main>`;
    document.body.style.overflowY = body;
    document.documentElement.style.overflowY = html;
    const parts = workspace();
    await hurry(fullPage(parts));
    document.body.style.overflowY = document.documentElement.style.overflowY = '';
    expect(parts.addTile.mock.calls[1]![1]).toBe(`picture 500 without ${moved ? 'cell' : ''}`);
  });

  it('does not jump to the next section of a page with scroll snapping', async () => {
    const real = globalThis.getComputedStyle;
    const root = document.documentElement;
    vi.stubGlobal('getComputedStyle', (element: Element) =>
      element === root ? { scrollSnapType: 'y mandatory', position: 'static' } : real(element),
    );
    root.id = 'root';
    const work = fullPage();
    await until('tile 500');
    expect(changed.get('root')).toEqual({ scrollSnapType: ['none', 'none'] });
    await hurry(work);
    root.removeAttribute('id');
    pageIsRestored();
  });

  it('that would take minutes is refused before capturing anything', async () => {
    layout.view = 200;
    layout.height = 200 * 250 + 1;
    const parts = workspace();
    parts.beginStitch.mockRejectedValue(new Error('Asked for'));
    expect(await hurry(codeOf(fullPage(parts)))).toBe('tooLarge');
    expect(captureTab()).not.toHaveBeenCalled();
    layout.height--;
    expect(await hurry(codeOf(fullPage(parts)))).toBe('captureFailed');
    expect(parts.beginStitch).toHaveBeenCalledTimes(1);
  });

  // With privacy.resistFingerprinting, Firefox tells pages 2 times the zoom.
  it.each([
    ['on a normal screen', 1000, 2, 1],
    ['on a large one', 1500, 2, 1.5],
    ['zoomed, where the width is rounded', 1090, 2.2222222222222223, 60 / 55],
    ['if Firefox tells the truth', 1333, 60 / 45, 60 / 45],
  ])('has the size that its pictures have in Firefox (%s)', async (_where, width, dpr, ratio) => {
    vi.stubEnv('BROWSER', 'firefox');
    vi.stubGlobal('innerWidth', 1000);
    // The scroll bar takes some of it.
    Object.assign(layout, { width: 985, dpr });
    const header = Buffer.alloc(33);
    header.write('\x89PNG\r\n\x1a\n', 'latin1');
    header.writeUInt32BE(width, 16);
    captureTab().mockResolvedValue(`data:image/png;base64,${header.toString('base64')}`);
    const parts = workspace();
    await hurry(fullPage(parts));
    expect(parts.beginStitch.mock.calls).toEqual([[{ width: 985, height: 1700, dpr: ratio }]]);
    // They overlap, as nobody knows yet whether that is a whole number.
    expect(parts.addTile.mock.calls.map(([, , y]) => y)).toEqual([0, 499, 998, 1200]);
  });

  it('is refused if the workspace finds it too large', async () => {
    const parts = workspace();
    const { ClipError: Failure } = await import('../src/shared/types');
    parts.beginStitch.mockRejectedValue(new Failure('tooLarge'));
    expect(await hurry(codeOf(fullPage(parts)))).toBe('tooLarge');
    expect(captureTab()).toHaveBeenCalledTimes(1);
    pageIsRestored();
  });

  it("is not that of the browser's PDF viewer", async () => {
    vi.spyOn(document, 'contentType', 'get').mockReturnValue('application/pdf');
    expect(await hurry(codeOf(fullPage()))).toBe('restrictedPage');
  });

  it('waits for another one of the same tab', async () => {
    const [first, second] = [workspace(), workspace()];
    const visible = hurryLater(() => screenshots.captureVisible(SOURCE, PNG));
    await hurry(Promise.all([fullPage(first), fullPage(second), visible()]));
    const tiles = [0, 500, 1000, 1200].map((y) => `tile ${y}`);
    expect(log.filter((entry) => entry.startsWith('tile'))).toEqual([...tiles, ...tiles]);
    // The page is as the user left it.
    expect(await visible()).toBe('picture 340 without ');
    pageIsRestored();
  });
});

/** Calls once, however often the result is needed. */
function hurryLater<T>(work: () => Promise<T>): () => Promise<T> {
  let result: Promise<T> | undefined;
  return () => (result ??= work());
}

describe('a page that changes its own address', () => {
  it.each(['?page=', '#/s'])('is captured (%s)', async (part) => {
    beforeScript = () => rewrite(`https://e.com/a${part}${Math.floor(layout.y / 500)}`);
    rewrite(`https://e.com/a${part}0`);
    layout.y = 0;
    expect(await hurry(codeOf(fullPage(workspace(), address)))).toBe('done');
    expect(log.filter((entry) => entry.startsWith('tile'))).toHaveLength(4);
  });

  it('is captured if the browser takes a moment to notice', async () => {
    beforeScript = () => {
      // Just after the picture was taken
      if (!log.at(-1)?.startsWith('capture') || address !== 'https://e.com/a') return;
      address = 'https://e.com/a?page=2';
      setTimeout(() => (tabs[7]!.url = address), 60);
    };
    expect(await hurry(codeOf(fullPage()))).toBe('done');
  });

  it('is another page if the tab says so', async () => {
    const work = codeOf(fullPage());
    await until('tile 500');
    tabs[7]!.url = 'https://e.com/next';
    expect(await hurry(work)).toBe('tabChanged');
  });

  it('is another page if that can be undone with Back', async () => {
    const parts = workspace();
    const work = codeOf(fullPage(parts));
    await until('tile 500');
    entries++;
    rewrite('https://e.com/b');
    expect(await hurry(work)).toBe('tabChanged');
    expect(parts.held.size).toBe(0);
    pageIsRestored();
  });

  it('is not another page if a frame adds a history entry', async () => {
    const work = codeOf(fullPage());
    await until('tile 500');
    entries++;
    await until('tile 1000');
    // Nor if its address changes at another time
    rewrite('https://e.com/a?page=2');
    expect(await hurry(work)).toBe('done');
    expect(log.filter((entry) => entry.startsWith('tile'))).toHaveLength(4);
  });

  it('is another page also after a frame added an entry', async () => {
    const work = codeOf(fullPage());
    await until('tile 500');
    entries++;
    await until('tile 1000');
    entries++;
    rewrite('https://e.com/a#/next');
    expect(await hurry(work)).toBe('tabChanged');
  });

  describe('and the user', () => {
    /** Calls the page's listeners, as only the browser can make a trusted event. */
    let pop: (isTrusted: boolean) => void;
    let listening: Set<unknown>;
    beforeEach(() => {
      listening = new Set();
      const [add, remove] = [globalThis.addEventListener, globalThis.removeEventListener];
      vi.stubGlobal('addEventListener', (type: string, listener: never) =>
        type === 'popstate' ? listening.add(listener) : add(type, listener),
      );
      vi.stubGlobal('removeEventListener', (type: string, listener: never) =>
        type === 'popstate' ? listening.delete(listener) : remove(type, listener),
      );
      pop = (isTrusted) =>
        listening.forEach((listener) => (listener as (event: object) => void)({ isTrusted }));
    });

    it.each([
      ['goes back to another page of it', 'https://e.com/before', true, 0, 'tabChanged'],
      ['goes back several and on from there', 'https://e.com/b', true, -2, 'tabChanged'],
      ['jumps to a part of it', 'https://e.com/a#part', true, 1, 'done'],
      // Some tell their own scripts about a new address like this.
      ['does nothing, but it makes such an event', 'https://e.com/a?page=2', false, 0, 'done'],
    ])('%s', async (_, url, isTrusted, more, expected) => {
      const work = codeOf(fullPage());
      await until('tile 500');
      entries += more;
      rewrite(url);
      pop(isTrusted);
      expect(await hurry(work)).toBe(expected);
      expect(listening.size).toBe(0);
      pageIsRestored();
    });

    it('goes back within it, and its address changes at another time', async () => {
      const work = codeOf(fullPage());
      await until('tile 500');
      pop(true);
      await until('tile 1000');
      rewrite('https://e.com/a?page=2');
      expect(await hurry(work)).toBe('done');
    });
  });

  it('keeps the reason for another failure', async () => {
    const parts = workspace();
    parts.addTile.mockImplementation(async () => {
      rewrite('https://e.com/a?page=9');
      throw new Error('It holds nothing with that ID');
    });
    expect(await hurry(codeOf(fullPage(parts)))).toBe('captureFailed');
  });

  it('has to be the one asked for', async () => {
    expect(await hurry(codeOf(fullPage(workspace(), 'https://e.com/before')))).toBe('tabChanged');
    // The tab went on just before the script came.
    beforeScript = () => rewrite('https://e.com/next');
    expect(await hurry(codeOf(fullPage()))).toBe('tabChanged');
    expect(captureTab()).not.toHaveBeenCalled();
    pageIsRestored();
  });
});

describe('a page that corrects where it is scrolled to', () => {
  /** It does so a moment later. */
  const correct = (to: (y: number) => number) => {
    const scroll = globalThis.scrollTo as unknown as (to: object) => void;
    vi.stubGlobal('scrollTo', (options: { top: number }) => {
      scroll(options);
      const { y } = layout;
      const end = layout.height - layout.view;
      if (y && y !== 340 && y !== end) setTimeout(() => (layout.y = Math.min(to(y), end)), 60);
    });
  };
  /** Each picture is of the place it is given for, and no row between them is missing. */
  const expectEveryRow = (parts: ReturnType<typeof workspace>) => {
    let end = 0;
    for (const [, picture, y] of parts.addTile.mock.calls) {
      expect(picture).toMatch(new RegExp(`^picture ${y} `));
      expect(y).toBeLessThanOrEqual(end);
      expect(y + layout.view).toBeGreaterThan(end);
      end = y + layout.view;
    }
    expect(end).toBe(layout.height);
  };

  it('upwards is captured, with screens that overlap', async () => {
    correct((y) => Math.floor(y / 70) * 70);
    const parts = workspace();
    expect(await hurry(codeOf(fullPage(parts)))).toBe('done');
    expect(parts.addTile.mock.calls.map(([, picture, y]) => [y, picture.split(' without')[0]])).toEqual(
      [0, 490, 980, 1200].map((y) => [y, `picture ${y}`]),
    );
    pageIsRestored();
  });

  // With 748, it only goes 2 pixels too far, and with 749 only one.
  it.each([726, 743, 748, 749, 760, 773, 790])('to the nearest line is captured with every row (%i high)', async (view) => {
    Object.assign(layout, { view, height: 2400 });
    correct((y) => Math.round(y / 50) * 50);
    const parts = workspace();
    expect(await hurry(codeOf(fullPage(parts)))).toBe('done');
    expectEveryRow(parts);
    pageIsRestored();
  });

  it.each([
    ['always as far', (y: number) => y + 30],
    ['always by a pixel', (y: number) => y + 1],
    // Asking for less once is not enough here.
    ['to the next line', (y: number) => Math.ceil(y / 70) * 70],
  ])('downwards is asked for less (%s)', async (_, to) => {
    correct(to);
    const parts = workspace();
    expect(await hurry(codeOf(fullPage(parts)))).toBe('done');
    expectEveryRow(parts);
    pageIsRestored();
  });

  it.each([
    // It would have to ask for what it has already.
    ['by a screen', (y: number) => y + 500, 3],
    ['to lines too far apart', (y: number) => Math.ceil(y / 900) * 900, 3],
    // Asked for less, it goes back to the screen before.
    ['or up again', (y: number) => (y === 500 ? 700 : 0), 3],
  ])('downwards is given up if rows would be missing (%s)', async (_, to, attempts) => {
    const asked: number[] = [];
    correct(to);
    const scroll = globalThis.scrollTo as unknown as (to: object) => void;
    vi.stubGlobal('scrollTo', (options: { top: number }) => {
      if (options.top !== 340 && options.top) asked.push(options.top);
      scroll(options);
    });
    const parts = workspace();
    expect(await hurry(codeOf(fullPage(parts)))).toBe('captureFailed');
    expect(parts.addTile).toHaveBeenCalledTimes(1);
    expect(asked).toHaveLength(attempts);
    expect(Math.min(...asked)).toBeGreaterThan(0);
    expect(parts.held.size).toBe(0);
    pageIsRestored();
  });

  it('is not at its end because it does not reach what it is asked for then', async () => {
    // Asked for less than 500, it does not move at all.
    const scroll = globalThis.scrollTo as unknown as (to: object) => void;
    vi.stubGlobal('scrollTo', (options: { top: number }) => {
      scroll(options.top > 0 && options.top < 340 ? { ...options, top: 0 } : options);
      if (layout.y === 500) setTimeout(() => (layout.y = 700), 60);
    });
    const parts = workspace();
    expect(await hurry(codeOf(fullPage(parts)))).toBe('captureFailed');
    expect(parts.addTile).toHaveBeenCalledTimes(1);
    pageIsRestored();
  });
});

describe('a user who scrolls meanwhile', () => {
  const times = (moves: number, to: number, when: 'before' | 'while') => {
    const real = captureTab().getMockImplementation()!;
    const move = () => {
      if (layout.y !== 500 || moves-- <= 0) return;
      layout.y = to;
    };
    if (when === 'while')
      captureTab().mockImplementation(async (windowId) => {
        const picture = await real(windowId);
        move();
        return picture;
      });
    else setInterval(move, 100);
  };
  const tiles = () => log.filter((entry) => entry.startsWith('tile'));
  const timers = () => vi.advanceTimersByTimeAsync(20_000);

  it.each([
    [0, 'before'], [0, 'while'], [1200, 'before'], [1200, 'while'], [200, 'while'],
  ] as const)('to %i (%s the capture) loses nothing', async (to, when) => {
    times(2, to, when);
    const parts = workspace();
    const work = codeOf(fullPage(parts));
    await timers();
    expect(await work).toBe('done');
    expect(tiles()).toEqual(['tile 0', 'tile 500', 'tile 1000', 'tile 1200']);
    expect(parts.addTile.mock.calls[1]![1]).toContain('picture 500');
    pageIsRestored();
  });

  it('now and then does not end it', async () => {
    const real = captureTab().getMockImplementation()!;
    let captures = 0;
    captureTab().mockImplementation(async (windowId) => {
      const picture = await real(windowId);
      // Each screen only succeeds the third time.
      if (++captures % 3) layout.y = 200;
      return picture;
    });
    expect(await hurry(codeOf(fullPage()))).toBe('done');
    expect(tiles()).toEqual(['tile 0', 'tile 500', 'tile 1000', 'tile 1200']);
    expect(captures).toBe(12);
  });

  it('by less than a CSS pixel is noticed, as that can be a row of the picture', async () => {
    layout.dpr = 1.25;
    const real = captureTab().getMockImplementation()!;
    let moves = 1;
    captureTab().mockImplementation(async (windowId) => {
      const picture = await real(windowId);
      if (layout.y === 499 && moves-- > 0) layout.y += 0.8;
      return picture;
    });
    expect(await hurry(codeOf(fullPage()))).toBe('done');
    expect(tiles()).toEqual(['tile 0', 'tile 499', 'tile 998', 'tile 1200']);
    expect(captureTab()).toHaveBeenCalledTimes(5);
  });

  it('sideways loses nothing either', async () => {
    let moves = 1;
    beforeScript = () => {
      if (layout.y === 500 && log.at(-1)?.startsWith('capture') && moves-- > 0) layout.x = 80;
    };
    expect(await hurry(codeOf(fullPage()))).toBe('done');
    expect(tiles()).toEqual(['tile 0', 'tile 500', 'tile 1000', 'tile 1200']);
    expect(captureTab()).toHaveBeenCalledTimes(5);
    pageIsRestored();
  });

  it.each(['before', 'while'] as const)('all the time ends it (%s the capture)', async (when) => {
    times(99, 1200, when);
    const parts = workspace();
    const work = codeOf(fullPage(parts));
    await timers();
    expect(await work).toBe('captureFailed');
    expect(tiles()).toEqual(['tile 0']);
    expect(captureTab()).toHaveBeenCalledTimes(when === 'while' ? 4 : 1);
    expect(parts.held.size).toBe(0);
    pageIsRestored();
  });

});

describe('the page is restored, and nothing is left in the workspace', () => {
  type Case = [string, () => void, string];
  it.each<Case>([
    ['the user goes to another tab', () => (tabs[7]!.active = false), 'tabChanged'],
    ['capturing fails', () => captureTab().mockRejectedValue(new Error('No')), 'captureFailed'],
  ])('if %s', async (_, change, code) => {
    const parts = workspace();
    const work = codeOf(fullPage(parts));
    await until('tile 500');
    expect(changed.size).toBe(2);
    change();
    expect(await hurry(work)).toBe(code);
    expect(parts.addTile).toHaveBeenCalledTimes(2);
    expect(parts.held.size).toBe(0);
    pageIsRestored();
  });

  it('if the workspace fails', async () => {
    const parts = workspace();
    parts.addTile.mockRejectedValue(new Error('It holds nothing with that ID'));
    expect(await hurry(codeOf(fullPage(parts)))).toBe('captureFailed');
    expect(parts.held.size).toBe(0);
    pageIsRestored();
  });

  it('if the background is stopped, by the page itself', async () => {
    const work = codeOf(fullPage());
    await until('tile 500');
    endPort[0]!();
    pageIsRestored();
    // In this test the background still runs. It must not go on with a page it no longer controls.
    expect(await hurry(work)).toBe('tabChanged');
    pageIsRestored();
  });

  it('before the page goes to the history, from where the user can come back', async () => {
    const work = codeOf(fullPage());
    await until('tile 500');
    dispatchEvent(new Event('pagehide'));
    pageIsRestored();
    await hurry(work);
  });
});

describe('a page that goes away', () => {
  it.each([
    ['another page', goOn],
    ['none, as the tab is closed', () => delete tabs[7]],
  ])('gives tabChanged and no other error: %s', async (_, change) => {
    const warn = vi.spyOn(console, 'warn');
    const parts = workspace();
    const work = codeOf(fullPage(parts));
    await until('tile 500');
    change();
    vi.mocked(browser.scripting.executeScript).mockRejectedValue(new Error('Cannot access contents of the page'));
    expect(await hurry(work)).toBe('tabChanged');
    expect(parts.held.size).toBe(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('is also noticed after the last picture', async () => {
    const parts = workspace();
    const real = captureTab().getMockImplementation()!;
    captureTab().mockImplementation(async (windowId) => {
      if (layout.y === 1200) goOn();
      return real(windowId);
    });
    expect(await hurry(codeOf(fullPage(parts)))).toBe('tabChanged');
    expect(parts.held.size).toBe(0);
  });

  it('is noticed if it was only loaded again', async () => {
    const work = codeOf(fullPage());
    await until('tile 500');
    // A new page knows nothing of the capture.
    delete (globalThis as { tagSpacesCapture?: object }).tagSpacesCapture;
    expect(await hurry(work)).toBe('tabChanged');
  });
});

it('gives up on a page that does not answer', async () => {
  vi.mocked(browser.scripting.executeScript).mockReturnValue(new Promise(() => {}) as never);
  expect(await hurry(codeOf(fullPage()))).toBe('captureFailed');
});
