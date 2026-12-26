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

import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { runJob } from '../src/background/jobs';
import { captureFullPage } from '../src/background/screenshots';
import { saveSetting } from '../src/shared/settings';
import type { CapturedPage, ClipAction, ClipRequest, ClipSource } from '../src/shared/types';
import { ClipError } from '../src/shared/types';
import { createWorkspace } from '../src/workspace/workspace';
import { createDownloadsWriter } from '../src/writer/downloads';
import type { SaveOptions, Writer } from '../src/writer/writer';

// Has tests of its own, in screenshots.test.ts.
vi.mock('../src/background/screenshots', async (original) => ({
  ...(await original<typeof import('../src/background/screenshots')>()),
  captureFullPage: vi.fn(),
}));

const ARTICLE = readFileSync('e2e/pages/article.html', 'utf8');
const PLAIN = '<html><head><title>Real title</title></head><body><p>Text</p></body></html>';
const MAP_URL = 'https://www.openstreetmap.org/#map=15/48.1401285/11.5732137';
const SHOT = 'data:image/jpeg;base64,U0hPVA==';
const SOURCE = { tabId: 7, windowId: 3 };
const SAVED_AT = { subfolder: '', ask: false, incognito: false };

interface Saved {
  name: string;
  options: SaveOptions;
  extension?: string;
  content?: string;
  url?: string;
}

/** What a file with a bookmark links to, and the picture in it. */
function bookmarkIn(content = ''): { address?: string | null; picture?: string | null } {
  const doc = new DOMParser().parseFromString(content, 'text/html');
  return {
    address: doc.querySelector('h1 > a')?.getAttribute('href'),
    picture: doc.querySelector('img')?.getAttribute('src'),
  };
}

const utf8 = (base64: string) => Buffer.from(base64, 'base64').toString('utf8');

/** The conversion is real. The writer keeps what it is given, and frees it as it should. */
function fakeParts(outcome: () => Promise<'saved' | 'cancelled'> = async () => 'saved') {
  const workspace = createWorkspace({
    fetch: async () => {
      throw new TypeError('Offline');
    },
    now: () => new Date('2026-01-02T03:04:05.000Z'),
  });
  const saved: Saved[] = [];
  const writer: Writer = {
    async writeFile(file, name, options) {
      try {
        const { base64, extension } = await workspace.getFile(file.id);
        saved.push({ name, options, extension, content: utf8(base64) });
        return await outcome();
      } finally {
        await workspace.release(file.id);
      }
    },
    async writeUrl(url, name, options) {
      saved.push({ name, options, url });
      return outcome();
    },
  };
  // Closing is only right once nothing is held any more.
  const closeWorkspaceIfIdle = vi.fn(async () => {
    idleWhenClosing.push(await workspace.isIdle());
  });
  const idleWhenClosing: boolean[] = [];
  return { workspace, writer, saved, closeWorkspaceIfIdle, idleWhenClosing };
}

/** The tab, with a page that scripts can be run in. */
function openPage(html: string, tab: object = {}) {
  document.documentElement.innerHTML = html.replace(/^[\s\S]*?<html[^>]*>|<\/html>\s*$/g, '');
  const state = {
    id: 7,
    windowId: 3,
    active: true,
    incognito: false,
    url: 'https://e.com/a/page.html',
    title: document.title,
    ...tab,
  };
  vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ ...state })) as never);
  const frame = { url: 'https://frame.e.com/' };
  const run = vi.spyOn(browser.scripting, 'executeScript').mockImplementation((async ({
    target,
    func,
    args = [],
  }: {
    target: { frameIds?: number[] };
    func: (...args: unknown[]) => unknown;
    args?: unknown[];
  }) => {
    // From its text, as the browser does it.
    const copy = new Function('location', 'args', `return (${func.toString()})(...args)`);
    const shown = target.frameIds?.[0] ? frame : state;
    return [{ frameId: 0, result: await copy({ href: shown.url }, args) }];
  }) as never);
  return { state, run };
}

function protectPage(url: string, title: string) {
  const page = openPage('', { url, title });
  page.run.mockRejectedValue(new Error('Missing host permission for the tab'));
  return page;
}

const takePicture = () =>
  vi.spyOn(browser.tabs, 'captureVisibleTab').mockImplementation((async () => SHOT) as never);

const request = (more: Partial<ClipRequest>): ClipRequest => ({
  action: 'html',
  source: SOURCE,
  ...more,
});

let warn: ReturnType<typeof vi.spyOn>;
// Pictures are taken 600 ms apart. Here, a second passes whenever somebody looks at the clock.
let clock = 0;
beforeEach(() => {
  fakeBrowser.reset();
  vi.spyOn(performance, 'now').mockImplementation(() => (clock += 1000));
  // jsdom has no object URLs.
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  vi.spyOn(browser.permissions, 'contains').mockImplementation((async () => true) as never);
  takePicture();
  // Failures are logged, as their result only has a code.
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  getSelection()?.removeAllRanges();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('name', () => {
  it("is the article's title, without page tags by default", async () => {
    const parts = fakeParts();
    openPage(ARTICLE, { title: 'Title of the tab' });
    const result = await runJob(request({ content: 'auto' }), parts);
    expect(result).toEqual({ ok: true, fileName: 'How to keep web pages.html' });
    expect(parts.saved).toMatchObject([{ name: 'How to keep web pages.html', options: SAVED_AT }]);
  });

  it.each([
    ['Firefox 162.0', 'Firefox 162.0.html'],
    ['report.pdf', 'report.html'],
  ])('of a page called "%s" is %s', async (title, fileName) => {
    openPage(PLAIN.replace('Real title', title));
    expect(await runJob(request({ content: 'full' }), fakeParts())).toEqual({ ok: true, fileName });
  });

  it('has the location tag, then page tags if auto-tagging is on', async () => {
    const parts = fakeParts();
    openPage(ARTICLE, { url: MAP_URL });
    await runJob(request({}), parts);
    await saveSetting('enableAutoTagging', true);
    await runJob(request({}), parts);
    expect(parts.saved.map(({ name }) => name)).toEqual([
      'How to keep web pages [8FWH4HRF+37].html',
      'How to keep web pages [8FWH4HRF+37 clipping web-archive tagging].html',
    ]);
  });

  it('is the one the user edited', async () => {
    await saveSetting('enableAutoTagging', true);
    const parts = fakeParts();
    openPage(ARTICLE, { url: MAP_URL });
    await runJob(request({ action: 'markdown', title: 'Mine', tags: ['a1', '猫'] }), parts);
    await runJob(request({ title: 'Mine', tags: [] }), parts);
    expect(parts.saved.map(({ name }) => name)).toEqual(['Mine [a1 猫].md', 'Mine.html']);
    expect(parts.saved[0]!.content).toContain('tags:\n  - "a1"\n  - "猫"\n');
  });

  it('follows the settings for the place', async () => {
    await saveSetting('downloadSubfolder', 'Clips/Web');
    await saveSetting('alwaysAskWhereToSave', true);
    const parts = fakeParts();
    openPage(ARTICLE, { incognito: true });
    await runJob(request({}), parts);
    expect(parts.saved[0]!.options).toEqual({ subfolder: 'Clips/Web', ask: true, incognito: true });
  });

  it('goes for the images in it, too, if the window is private', async () => {
    const parts = fakeParts();
    const convert = vi.spyOn(parts.workspace, 'convert');
    openPage(ARTICLE, { incognito: true });
    await runJob(request({}), parts);
    openPage(ARTICLE);
    await runJob(request({}), parts);
    expect(convert.mock.calls.map(([, { incognito }]) => incognito)).toEqual([true, false]);
  });
});

describe('a name that Chrome refuses, as it does names with these four endings', () => {
  const REFUSED = ['url', 'lnk', 'scf', 'local'];
  // All but "download", with what else each needs
  const SOURCES: Record<Exclude<ClipAction, 'download'>, Partial<ClipSource>> = {
    html: {},
    markdown: {},
    complete: {},
    screenshot: {},
    fullScreenshot: {},
    bookmark: {},
    image: { targetUrl: 'https://e.com/image.url' },
    linkBookmark: { targetUrl: 'https://e.com/link.url' },
  };

  it.each(Object.keys(SOURCES) as (keyof typeof SOURCES)[])('is given to no file (%s)', async (action) => {
    const parts = fakeParts();
    vi.mocked(captureFullPage).mockImplementation(async () => 'stitch');
    const png = { base64: 'UE5H', mime: 'image/png', extension: 'png' };
    vi.spyOn(parts.workspace, 'finishStitch').mockImplementation(() => parts.workspace.putFile(png));
    parts.workspace.fetchImage = () => parts.workspace.putFile(png);
    vi.spyOn(browser.tabs, 'captureVisibleTab').mockImplementation(
      (async () => 'data:image/png;base64,UE5H') as never,
    );
    Object.assign(fakeBrowser, {
      pageCapture: { saveAsMHTML: (_: object, done: (mhtml: Blob) => void) => done(new Blob(['MHTML'])) },
    });
    for (const ending of REFUSED) {
      const title = `Links.${ending}`;
      const url = `https://e.com/page.${ending}`;
      openPage(`<html><head><title>${title}</title></head><body><p>Text</p></body></html>`, { url });
      const source = { ...SOURCE, linkText: title, ...SOURCES[action] };
      for (const more of [{}, { title, tags: [] }, { title, tags: [`tag.${ending}`] }])
        expect((await runJob(request({ action, source, ...more }), parts)).ok).toBe(true);
    }
    expect(parts.saved).toHaveLength(12);
    for (const { name } of parts.saved) expect(name).not.toMatch(/\.(url|lnk|scf|local)\.?$/i);
  });

  // The popup doesn't offer to download such a file, whose name is its own.
  it.each(REFUSED)('fails with what the browser says if the tab shows such a file (%s)', async (ending) => {
    const parts = fakeParts();
    const download = vi.fn<(options: { filename: string }) => Promise<number>>(async () => {
      throw new Error('Invalid filename');
    });
    const { downloads } = fakeBrowser;
    const event = { addListener: () => {} };
    Object.assign(fakeBrowser, { downloads: { download, onChanged: event, onErased: event } });
    try {
      const writer = createDownloadsWriter({
        release: async () => {},
        closeWorkspaceIfIdle: parts.closeWorkspaceIfIdle,
      });
      openPage(PLAIN, { url: `https://e.com/Links.${ending}` });
      expect(await runJob(request({ action: 'download' }), { ...parts, writer })).toEqual({
        ok: false,
        error: 'saveFailed',
        detail: 'Invalid filename',
      });
      expect(download.mock.calls[0]![0].filename).toBe(`Real title.${ending}`);
    } finally {
      Object.assign(fakeBrowser, { downloads });
    }
  });
});

describe('page', () => {
  const PICK = '<html><head><title>Pick</title></head><body><p>Around</p><div id="pick"><p>Only <b>this</b></p></div></body></html>';
  const select = () => getSelection()!.selectAllChildren(document.getElementById('pick')!);

  it('is the selection if there is one, except from the page menu', async () => {
    const parts = fakeParts();
    const { run } = openPage(PICK);
    select();
    for (const content of ['auto', undefined, 'selection', 'simplified', 'full'] as const)
      await runJob(request({ content }), parts);
    const asked = run.mock.calls.map(([injection]) => (injection as { args?: unknown[] }).args);
    expect(asked).toEqual([[true], [true], [true], [false], [false]]);
    const around = parts.saved.map(({ content }) => content!.includes('Around'));
    expect(around).toEqual([false, false, false, true, true]);
    for (const { content } of parts.saved) expect(content).toContain('<p>Only <b>this</b></p>');
  });

  it('is not a selection without anything to see in it', async () => {
    const parts = fakeParts();
    const saveAround = async (picked: string) => {
      openPage(PICK.replace('<p>Only <b>this</b></p>', picked));
      select();
      await runJob(request({ content: 'auto' }), parts);
      return parts.saved.at(-1)!.content!.includes('Around');
    };
    for (const nothing of ['<p></p><p>\n&nbsp;</p>', '<br>', '<script>1</script><style>p {}</style>'])
      expect(await saveAround(nothing)).toBe(true);
    for (const something of ['x', '<p><img src="a.png"></p>', '<svg></svg>', '<video></video>'])
      expect(await saveAround(something)).toBe(false);
  });

  describe('without readable content', () => {
    const FRAME = '<html><head><title>Mail</title></head><body><iframe src="https://f.com/"></iframe></body></html>';
    beforeEach(() => saveSetting('enableFrontMatter', true));

    it.each(['html', 'markdown'] as const)('is not saved if nobody saw that, as from the menu (%s)', async (action) => {
      const parts = fakeParts();
      openPage(FRAME);
      const job = request({ action, content: 'simplified', unseen: true });
      expect(await runJob(job, parts)).toEqual({ ok: false, error: 'noContent' });
      expect(parts.saved).toEqual([]);
      expect(parts.idleWhenClosing).toEqual([true]);
    });

    it.each(['html', 'markdown'] as const)('can still be saved from the popup, which says so (%s)', async (action) => {
      const parts = fakeParts();
      openPage(FRAME);
      const job = request({ action, content: 'full' });
      expect(await runJob(job, parts)).toMatchObject({ ok: true });
    });

    it.each(['html', 'markdown'] as const)('is not one with only a picture (%s)', async (action) => {
      const parts = fakeParts();
      openPage(PICK.replace('<p>Only <b>this</b></p>', '<img src="a.png">'));
      select();
      const selection = request({ action, content: 'selection', unseen: true });
      expect(await runJob(selection, parts)).toMatchObject({ ok: true });
      openPage('<html><head></head><body><img src="a.png"></body></html>');
      const page = request({ action, content: 'simplified', unseen: true });
      expect(await runJob(page, parts)).toMatchObject({ ok: true });
      for (const { content } of parts.saved) expect(content).toContain('/a.png');
    });
  });

  describe('that was clicked in a frame, as for editing', () => {
    const FRAME = { html: '<p>In the frame</p>', url: 'https://f.com/x', baseUrl: 'https://f.com/', title: 'Frame' };
    const OUTER = { ...FRAME, html: '<p>Around</p>', url: 'https://e.com/a/page.html', title: 'Page' };
    const source = { ...SOURCE, frameId: 4 };

    /** `selected`: in the frame, or null if that is gone. */
    function openFrames(selected: object | null) {
      const page = openPage(PLAIN, { title: 'Page' });
      page.run.mockImplementation((async ({ target, args }: { target: { frameIds: number[] }; args: unknown[] }) => {
        if (!target.frameIds[0]) return [{ result: OUTER }];
        if (!selected) throw new Error('No frame with id 4 in tab with id 7.');
        return [{ result: args.length ? { ...FRAME, ...selected } : null }];
      }) as never);
      return page;
    }

    it('has only the selection from there', async () => {
      const parts = fakeParts();
      openFrames({ selectionHtml: '<a href="b.html">b</a>' });
      expect(await runJob(request({ source }), parts)).toEqual({ ok: true, fileName: 'Page.html' });
      const { content } = parts.saved[0]!;
      expect(content).toContain('data-sourceurl="https://e.com/a/page.html"');
      expect(content).toContain('<a href="https://f.com/b.html">b</a>');
    });

    it.each([
      ['nothing is selected there', {}],
      ['the frame is gone', null],
    ])('is the page around it if %s', async (_what, selected) => {
      const parts = fakeParts();
      openFrames(selected);
      for (const content of ['auto', 'full'] as const)
        expect(await runJob(request({ source, content }), parts)).toEqual({ ok: true, fileName: 'Page.html' });
      for (const { content } of parts.saved) {
        expect(content).toContain('Around');
        expect(content).not.toContain('In the frame');
      }
    });

    it('is complete under the name of the page around it', async () => {
      const parts = fakeParts();
      openFrames({}).run.mockImplementation((async ({ target }: { target: { frameIds: number[] } }) => {
        const [frame] = target.frameIds;
        return [{ result: frame ? { ...FRAME, html: ARTICLE } : OUTER }];
      }) as never);
      Object.assign(fakeBrowser, {
        pageCapture: { saveAsMHTML: (_: object, done: (mhtml: Blob) => void) => done(new Blob(['MHTML'])) },
      });
      const result = await runJob(request({ action: 'complete', source }), parts);
      expect(result).toEqual({ ok: true, fileName: 'Page.mhtml' });
    });
  });

  it('has a picture of the page if that setting is on', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const capture = takePicture();
    await runJob(request({}), parts);
    await runJob(request({ action: 'markdown' }), parts);
    await saveSetting('enableScreenshotEmbedding', false);
    await runJob(request({}), parts);
    const pictures = parts.saved.map(({ content }) => content!.includes(SHOT));
    expect(pictures).toEqual([true, false, false]);
    expect(capture.mock.calls).toEqual([[3, { format: 'jpeg', quality: 90 }]]);
  });

  it('has no picture of another tab', async () => {
    const parts = fakeParts();
    const page = openPage(ARTICLE, { active: false });
    const capture = takePicture();
    await runJob(request({}), parts);
    expect(capture).not.toHaveBeenCalled();
    // Switched just before the picture was taken
    page.state.active = true;
    capture.mockImplementation((async () => {
      page.state.active = false;
      return SHOT;
    }) as never);
    await runJob(request({}), parts);
    expect(capture).toHaveBeenCalled();
    for (const { content } of parts.saved) expect(content).not.toContain(SHOT);
  });

  it('gives a reason if it is protected', async () => {
    const parts = fakeParts();
    protectPage('chrome://version/', 'About Version');
    expect(await runJob(request({}), parts)).toEqual({ ok: false, error: 'restrictedPage' });
    expect(parts.idleWhenClosing).toEqual([true]);
  });
});

describe('page read by the popup', () => {
  const PAGE: CapturedPage = { html: '<p>Read before</p>', url: 'https://e.com/before', title: 'Before' };

  it('is saved without reading the tab again, even if that was closed', async () => {
    const parts = fakeParts();
    const { run } = openPage('<html><body>Now</body></html>', { url: 'https://e.com/now' });
    vi.spyOn(browser.tabs, 'get').mockRejectedValue(new Error('No tab with id: 7.'));
    vi.spyOn(browser.extension, 'isAllowedIncognitoAccess').mockResolvedValue(true as never);
    const id = await parts.workspace.putPage(PAGE);
    const result = await runJob(request({ captured: { id, kind: 'page' } }), parts);
    expect(result).toEqual({ ok: true, fileName: 'Before.html' });
    expect(run).not.toHaveBeenCalled();
    expect(parts.saved[0]!.content).toContain('data-sourceurl="https://e.com/before"');
    // Not knowing whether the tab was private, it stays out of the history.
    expect(parts.saved[0]!.options.incognito).toBe(true);
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('gets the picture taken with it, never one of the page that came after', async () => {
    const parts = fakeParts();
    openPage('<html><body>Now</body></html>', { url: 'https://e.com/now' });
    const capture = takePicture();
    const before = 'data:image/jpeg;base64,QkVGT1JF';
    const pages = [{ ...PAGE, screenshot: before }, PAGE];
    for (const page of pages) {
      const captured = { id: await parts.workspace.putPage(page), kind: 'page' } as const;
      await runJob(request({ captured }), parts);
    }
    expect(parts.saved[0]!.content).toContain(`data-screenshot="${before}"`);
    expect(parts.saved[1]!.content).not.toContain('data-screenshot');
    expect(capture).not.toHaveBeenCalled();
  });
});

describe('bookmark', () => {
  it('has the address, and a picture only if that setting is on', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const capture = takePicture();
    await runJob(request({ action: 'bookmark' }), parts);
    await saveSetting('enableScreenshotEmbedding', false);
    await runJob(request({ action: 'bookmark' }), parts);
    const [full, plain] = parts.saved;
    const address = 'https://e.com/a/page.html';
    expect(bookmarkIn(full!.content)).toEqual({ address, picture: SHOT });
    expect(bookmarkIn(plain!.content)).toEqual({ address, picture: undefined });
    expect(plain!.content).not.toContain('data:image');
    for (const { name } of parts.saved) expect(name).toBe('How to keep web pages.html');
    expect(capture.mock.calls).toEqual([[3, { format: 'jpeg', quality: 95 }]]);
  });

  it('is saved if the picture fails', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    takePicture().mockRejectedValue(new Error('No access'));
    const result = await runJob(request({ action: 'bookmark' }), parts);
    expect(result.ok).toBe(true);
    expect(bookmarkIn(parts.saved[0]!.content)).toEqual({ address: 'https://e.com/a/page.html' });
  });

  it("has the tab's title on a protected page", async () => {
    const parts = fakeParts();
    protectPage('chrome://version/', 'About Version');
    const result = await runJob(request({ action: 'bookmark' }), parts);
    expect(result).toEqual({ ok: true, fileName: 'About Version.html' });
    expect(parts.saved[0]!.content).toContain('<p>chrome://version/</p>');
  });

  it('keeps characters outside Latin', async () => {
    const parts = fakeParts();
    openPage(ARTICLE, { url: 'https://e.com/猫' });
    await runJob(request({ action: 'bookmark' }), parts);
    expect(parts.saved[0]!.content).toContain('<p>https://e.com/猫</p>');
  });

  // Chrome and Firefox refuse to save any .url file.
  it.each([
    ['chrome', 'Chrome'],
    ['firefox', 'Firefox'],
  ])('is a small page that describes itself (%s)', async (name, shown) => {
    vi.stubEnv('BROWSER', name);
    const parts = fakeParts();
    openPage(ARTICLE, { url: 'https://e.com/猫' });
    const result = await runJob(request({ action: 'bookmark', title: 'Mine', tags: ['a1'] }), parts);
    expect(result).toEqual({ ok: true, fileName: 'Mine [a1].html' });
    await runJob(request({ action: 'bookmark' }), parts);
    const { content } = parts.saved[1]!;
    const { body } = new DOMParser().parseFromString(content!, 'text/html');
    const { createdwith, sourceurl, scrappedon, screenshot } = body.dataset;
    expect(createdwith).toBe(`TagSpaces Web Clipper (${shown})`);
    expect(sourceurl).toBe('https://e.com/猫');
    expect(new Date(scrappedon!).toISOString()).toBe(scrappedon);
    expect(screenshot).toBe(SHOT);
    expect(body.querySelector('h1 > a')!.textContent).toBe('How to keep web pages');
    expect(bookmarkIn(content)).toEqual({ address: 'https://e.com/%E7%8C%AB', picture: SHOT });
  });
});

describe('complete page', () => {
  /** Without a result, Chrome explains why in `lastError`. */
  const captureAs = (capture: () => Blob | undefined) => {
    const saveAsMHTML = vi.fn((_target: object, done: (mhtml?: Blob) => void) => done(capture()));
    Object.assign(fakeBrowser, { pageCapture: { saveAsMHTML } });
    return saveAsMHTML;
  };
  const failToRead = (name: string) =>
    function (this: FileReader) {
      Object.defineProperty(this, 'error', { value: new DOMException('Failed', name) });
      this.onerror!({} as never);
    };
  const readNothing = function (this: FileReader) {
    Object.defineProperty(this, 'result', { value: '' });
    this.onload!({} as never);
  };

  it('is an MHTML file in Chrome', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const saveAsMHTML = captureAs(() => new Blob(['MHTML of 猫']));
    const result = await runJob(request({ action: 'complete' }), parts);
    expect(result).toEqual({ ok: true, fileName: 'How to keep web pages.mhtml' });
    expect(saveAsMHTML.mock.calls.map(([target]) => target)).toEqual([{ tabId: 7 }]);
    expect(parts.saved).toMatchObject([{ extension: 'mhtml', content: 'MHTML of 猫' }]);
  });

  it('gives a reason on a protected page', async () => {
    const parts = fakeParts();
    protectPage('chrome://version/', 'About Version');
    captureAs(() => undefined);
    const result = await runJob(request({ action: 'complete' }), parts);
    expect(result).toEqual({ ok: false, error: 'restrictedPage' });
  });

  it("is not the browser's PDF viewer, also under a name the user has chosen", async () => {
    const parts = fakeParts();
    openPage('<html><body></body></html>');
    vi.spyOn(document, 'contentType', 'get').mockReturnValue('application/pdf');
    const saveAsMHTML = captureAs(() => new Blob(['MHTML of the viewer']));
    for (const name of [{}, { title: 'Paper', tags: [] }]) {
      const result = await runJob(request({ action: 'complete', ...name }), parts);
      expect(result).toEqual({ ok: false, error: 'restrictedPage' });
    }
    expect(saveAsMHTML).not.toHaveBeenCalled();
  });

  it('says so if Chrome fails to capture it', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    Object.assign(browser.runtime, { lastError: { message: 'Failed to generate MHTML.' } });
    captureAs(() => undefined);
    const result = await runJob(request({ action: 'complete' }), parts);
    Object.assign(browser.runtime, { lastError: undefined });
    expect(result).toEqual({ ok: false, error: 'captureFailed' });
  });

  // Both were seen in Chrome 145.
  it.each(['NotFoundError', 'NotReadableError'])(
    'is captured again if Chrome deletes its file too early (%s), but not for ever',
    async (problem) => {
      const parts = fakeParts();
      openPage(ARTICLE);
      const saveAsMHTML = captureAs(() => new Blob(['MHTML']));
      const read = vi
        .spyOn(FileReader.prototype, 'readAsDataURL')
        .mockImplementationOnce(failToRead(problem));
      expect((await runJob(request({ action: 'complete' }), parts)).ok).toBe(true);
      expect(saveAsMHTML).toHaveBeenCalledTimes(2);
      read.mockImplementation(failToRead(problem));
      const result = await runJob(request({ action: 'complete' }), parts);
      expect(result).toEqual({ ok: false, error: 'captureFailed' });
      expect(saveAsMHTML).toHaveBeenCalledTimes(7);
    },
  );

  it.each([
    ['SecurityError', 10, 'captureFailed'],
    ['NotReadableError', 400 * 1024 * 1024, 'tooLarge'],
    // Chrome 145 reads about 390 MB as an empty text, without an error.
    ['nothing', 390 * 1024 * 1024, 'tooLarge'],
  ])('is captured only once if reading gives %s (%i bytes)', async (problem, size, error) => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const mhtml = new Blob(['MHTML']);
    Object.defineProperty(mhtml, 'size', { value: size });
    const saveAsMHTML = captureAs(() => mhtml);
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(
      problem === 'nothing' ? readNothing : failToRead(problem),
    );
    const result = await runJob(request({ action: 'complete' }), parts);
    expect(result).toEqual({ ok: false, error });
    expect(saveAsMHTML).toHaveBeenCalledTimes(1);
  });

  it('is given up after 2 minutes, as Chrome never answers for a crashed tab', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const saveAsMHTML = vi.fn();
    Object.assign(fakeBrowser, { pageCapture: { saveAsMHTML } });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let result: unknown;
    void runJob(request({ action: 'complete' }), parts).then((value) => (result = value));
    // Not vi.waitFor, which would move the fake time on
    while (!saveAsMHTML.mock.calls.length) await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(119_000);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1_000);
    vi.useRealTimers();
    await vi.waitFor(() => expect(result).toEqual({ ok: false, error: 'captureFailed' }));
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  describe('in Firefox', () => {
    const log: string[] = [];
    const dialog = (work: () => Promise<string>) => {
      vi.stubEnv('BROWSER', 'firefox');
      log.length = 0;
      Object.assign(browser.tabs, {
        saveAsPDF: async ({ toFileName }: { toFileName: string }) => {
          log.push(`dialog for ${toFileName}`);
          // The page is left as it is.
          expect(document.title).toBe('How to keep web pages');
          return work();
        },
      });
      vi.spyOn(browser.windows, 'update').mockImplementation((async (id: number, change: object) =>
        void log.push(`window ${id} ${JSON.stringify(change)}`)) as never);
      vi.spyOn(browser.tabs, 'update').mockImplementation((async (id: number, change: object) =>
        void log.push(`tab ${id} ${JSON.stringify(change)}`)) as never);
    };

    it.each([
      ['saved', { ok: true, fileName: 'My page.pdf' }],
      ['replaced', { ok: true, fileName: 'My page.pdf' }],
      ['canceled', { ok: false, error: 'cancelled' }],
      ['not_saved', { ok: false, error: 'pdfFailed' }],
      ['not_replaced', { ok: false, error: 'pdfFailed' }],
    ])('is a PDF of the original tab (%s)', async (status, expected) => {
      const parts = fakeParts();
      // The tab has been moved to another window since.
      openPage(ARTICLE, { windowId: 9 });
      dialog(async () => status);
      const result = await runJob(request({ action: 'complete', title: 'My page', tags: [] }), parts);
      expect(result).toEqual(expected);
      expect(log).toEqual(['window 9 {"focused":true}', 'tab 7 {"active":true}', 'dialog for My page.pdf']);
      expect(parts.saved).toEqual([]);
    });

    it('fails if the dialog does', async () => {
      const parts = fakeParts();
      openPage(ARTICLE);
      dialog(async () => {
        throw new Error('Printing failed');
      });
      const result = await runJob(request({ action: 'complete' }), parts);
      expect(result).toEqual({ ok: false, error: 'pdfFailed' });
      expect(log.at(-1)).toBe('dialog for How to keep web pages.pdf');
    });

    it('is not one of a page or tab that came after', async () => {
      const parts = fakeParts();
      const page = openPage(ARTICLE);
      const { url } = page.state;
      const captured = async () => ({
        id: await parts.workspace.putPage({ html: ARTICLE, url, title: 'A' }),
        kind: 'page' as const,
      });
      const changed = { ok: false, error: 'tabChanged' };
      // While the dialog was open
      dialog(async () => {
        page.state.url = 'https://e.com/b';
        return 'saved';
      });
      expect(await runJob(request({ action: 'complete' }), parts)).toEqual(changed);
      expect(log).toHaveLength(3);
      // Before
      const job = request({ action: 'complete', captured: await captured() });
      expect(await runJob(job, parts)).toEqual(changed);
      expect(log).toHaveLength(3);
      // Another tab came to the front.
      Object.assign(page.state, { url, active: false });
      expect(await runJob(request({ action: 'complete' }), parts)).toEqual(changed);
      expect(log.filter((entry) => entry.startsWith('dialog'))).toHaveLength(1);
    });
  });
});

describe('screenshot', () => {
  const PNG = 'data:image/png;base64,UE5H';
  const CHANGED = { ok: false, error: 'tabChanged' };
  const capture = () =>
    vi.spyOn(browser.tabs, 'captureVisibleTab').mockImplementation((async () => PNG) as never);

  /** A full-page capture whose joined picture is the text "Joined". */
  function fullPage(parts: ReturnType<typeof fakeParts>) {
    vi.mocked(captureFullPage).mockImplementation(async () => {
      // Held like a stitch, which would need a canvas
      return parts.workspace.putPage({ html: '', url: '', title: 'Stitch' });
    });
    return vi
      .spyOn(parts.workspace, 'finishStitch')
      .mockImplementation(async (id) => {
        await parts.workspace.release(id);
        return parts.workspace.putFile({ base64: btoa('Joined'), mime: 'image/png', extension: 'png' });
      });
  }

  it.each(['screenshot', 'fullScreenshot'] as const)(
    'has its kind, site and local date in the name (%s)',
    async (action) => {
      vi.stubEnv('TZ', 'Asia/Tokyo');
      vi.setSystemTime('2025-12-31T20:00:00Z');
      const parts = fakeParts();
      openPage(ARTICLE);
      capture();
      fullPage(parts);
      await runJob(request({ action, title: 'Mine', tags: ['a1', '猫'] }), parts);
      openPage(ARTICLE, { url: 'https://user@www.e.com:8080/#map=15/48.1401285/11.5732137' });
      await runJob(request({ action }), parts);
      openPage(ARTICLE, { url: 'file:///Users/me/a.html' });
      await runJob(request({ action }), parts);
      expect(parts.saved.map(({ name }) => name)).toEqual([
        'Mine [a1 猫 screenshot e.com 20260101].png',
        'How to keep web pages [screenshot www.e.com 20260101].png',
        'How to keep web pages [screenshot 20260101].png',
      ]);
      expect(parts.saved[0]!.content).toBe(action === 'screenshot' ? 'PNG' : 'Joined');
      expect(parts.idleWhenClosing).toEqual([true, true, true]);
    },
  );

  it.each(['screenshot', 'fullScreenshot'] as const)('follows the settings for the place (%s)', async (action) => {
    await saveSetting('downloadSubfolder', 'Clips');
    await saveSetting('alwaysAskWhereToSave', true);
    const parts = fakeParts();
    openPage(ARTICLE, { incognito: true });
    capture();
    fullPage(parts);
    await runJob(request({ action }), parts);
    expect(parts.saved[0]!.options).toEqual({ subfolder: 'Clips', ask: true, incognito: true });
  });

  it.each([
    ['png', { format: 'png' }],
    ['jpeg', { format: 'jpeg', quality: 75 }],
    // No browser captures in this format.
    ['webp', { format: 'png' }],
  ] as const)('has the format and quality of the settings (%s)', async (format, options) => {
    await saveSetting('screenshotFormat', format);
    await saveSetting('screenshotQuality', 75);
    const parts = fakeParts();
    openPage(ARTICLE);
    const taken = capture();
    const finish = fullPage(parts);
    const encode = vi.spyOn(parts.workspace, 'encodeScreenshot').mockRejectedValue(new Error('No canvas'));
    await runJob(request({ action: 'screenshot' }), parts);
    expect(taken.mock.calls).toEqual([[3, options]]);
    expect(encode).toHaveBeenCalledWith(PNG, format, 75);
    await runJob(request({ action: 'fullScreenshot' }), parts);
    expect(finish).toHaveBeenCalledWith(expect.any(String), format, 75);
  });

  it('is possible on a protected page', async () => {
    const parts = fakeParts();
    protectPage('chrome://version/', 'About Version');
    capture();
    const result = await runJob(request({ action: 'screenshot', tags: [] }), parts);
    expect(result).toMatchObject({ ok: true, fileName: expect.stringMatching(/^About Version \[screenshot version \d{8}\]\.png$/) });
  });

  it('is of the page read before, or of none', async () => {
    const action = 'screenshot';
    const parts = fakeParts();
    const page = openPage(PLAIN);
    const taken = capture();
    const before = { html: ARTICLE, url: 'https://e.com/before', title: 'Before' };
    const captured = async () => ({ id: await parts.workspace.putPage(before), kind: 'page' }) as const;
    expect(await runJob(request({ action, captured: await captured() }), parts)).toEqual(CHANGED);
    expect(taken).not.toHaveBeenCalled();
    // The tab goes on while it is taken.
    const goOn = () => void (page.state.url = 'https://e.com/next');
    page.state.url = before.url;
    taken.mockImplementation((async () => (goOn(), PNG)) as never);
    expect(await runJob(request({ action, captured: await captured() }), parts)).toEqual(CHANGED);
    expect(parts.saved).toEqual([]);
    expect(parts.idleWhenClosing).toEqual([true, true]);
  });

  it('of the whole page asks for the one read before, which may have another address then', async () => {
    const parts = fakeParts();
    const page = openPage(PLAIN);
    fullPage(parts);
    const before = { html: ARTICLE, url: 'https://e.com/before', title: 'Before' };
    const job = async () =>
      request({
        action: 'fullScreenshot',
        captured: { id: await parts.workspace.putPage(before), kind: 'page' },
      });
    vi.mocked(captureFullPage).mockClear();
    page.state.url = 'https://e.com/before?page=2';
    expect((await runJob(await job(), parts)).ok).toBe(true);
    expect(vi.mocked(captureFullPage).mock.calls[0]![2]).toBe(before.url);
    vi.mocked(captureFullPage).mockRejectedValue(new ClipError('tabChanged'));
    expect(await runJob(await job(), parts)).toEqual(CHANGED);
    expect(parts.saved).toHaveLength(1);
    expect(parts.idleWhenClosing).toEqual([true, true]);
  });

  it('is not of a page that came just before it was taken', async () => {
    const parts = fakeParts();
    const page = openPage(ARTICLE);
    const taken = capture();
    const get = vi.mocked(browser.tabs.get as (id: number) => Promise<object>);
    const real = get.getMockImplementation()!;
    get.mockImplementation(async (id) => {
      const tab = await real(id);
      // At the start of the job, and to check the page
      if (get.mock.calls.length === 2) page.state.url = 'https://e.com/next';
      return tab;
    });
    const job = request({ action: 'screenshot', title: 'Mine', tags: [] });
    expect(await runJob(job, parts)).toEqual(CHANGED);
    expect(taken).toHaveBeenCalledTimes(1);
  });

  it('of the whole page keeps nothing else meanwhile, as the background may be stopped', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const idle: boolean[] = [];
    vi.mocked(captureFullPage).mockImplementation(async () => {
      idle.push(await parts.workspace.isIdle());
      throw new ClipError('captureFailed');
    });
    await runJob(request({ action: 'fullScreenshot' }), parts);
    expect(idle).toEqual([true]);
  });

  it('leaves nothing behind if joining fails', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    fullPage(parts).mockRejectedValue(new ClipError('tooLarge'));
    const result = await runJob(request({ action: 'fullScreenshot' }), parts);
    expect(result).toEqual({ ok: false, error: 'tooLarge' });
    expect(parts.idleWhenClosing).toEqual([true]);
  });
});

describe('a page that cannot be examined', () => {
  it('still gets a bookmark, with its own title', async () => {
    const parts = fakeParts();
    openPage(PLAIN);
    vi.spyOn(parts.workspace, 'inspect').mockRejectedValue(new Error('Broken page'));
    const result = await runJob(request({ action: 'bookmark' }), parts);
    expect(result).toEqual({ ok: true, fileName: 'Real title.html' });
  });
});

describe('a tab that goes on to another page', () => {
  const OTHER = { url: 'https://e.com/b.html', title: 'B' };
  const CHANGED = { ok: false, error: 'tabChanged' };
  const MHTML = new Blob(['MHTML']);

  /** Lets the tab go on right after the page was read. */
  function goOnAfter(page: ReturnType<typeof openPage>, change: object = OTHER) {
    const run = page.run.getMockImplementation()!;
    page.run.mockImplementation((async (...args: Parameters<typeof run>) => {
      const result = await run(...args);
      Object.assign(page.state, change);
      return result;
    }) as never);
  }
  const capture = (work: () => void, mhtml: Blob | null = MHTML) => {
    const saveAsMHTML = vi.fn((_target: object, done: (mhtml?: Blob) => void) => {
      work();
      done(mhtml ?? undefined);
    });
    Object.assign(fakeBrowser, { pageCapture: { saveAsMHTML } });
    return saveAsMHTML;
  };

  it('is not saved under the address of the next page', async () => {
    const parts = fakeParts();
    goOnAfter(openPage(ARTICLE));
    expect(await runJob(request({}), parts)).toEqual(CHANGED);
    goOnAfter(openPage(ARTICLE));
    expect(await runJob(request({ source: { ...SOURCE, frameId: 4 } }), parts)).toEqual(CHANGED);
    expect(parts.saved).toEqual([]);
  });

  it.each([
    ['went on', OTHER, 'Frame with ID 0 was removed.'],
    ['was closed', null, 'No tab with id: 7.'],
  ])('is named as the reason if it %s while the script was waiting', async (_, next, message) => {
    const parts = fakeParts();
    const page = openPage(ARTICLE);
    page.run.mockImplementation(async () => {
      if (next) Object.assign(page.state, next);
      else vi.spyOn(browser.tabs, 'get').mockRejectedValue(new Error(message));
      throw new Error(message);
    });
    expect(await runJob(request({}), parts)).toEqual(CHANGED);
  });

  it('has the title and address it ended up with while loading', async () => {
    const parts = fakeParts();
    const page = openPage(PLAIN, { url: 'https://e.com/loading', title: 'e.com/loading' });
    const run = page.run.getMockImplementation()!;
    // Scripts run once the page is there.
    page.run.mockImplementation((async (...args: Parameters<typeof run>) => {
      page.state.url = 'https://e.com/canonical';
      return run(...args);
    }) as never);
    expect(await runJob(request({}), parts)).toEqual({ ok: true, fileName: 'Real title.html' });
    expect(parts.saved[0]!.content).toContain('data-sourceurl="https://e.com/canonical"');
    page.state.url = 'https://e.com/loading';
    await runJob(request({ action: 'bookmark' }), parts);
    expect(parts.saved[1]!.name).toBe('Real title.html');
    expect(bookmarkIn(parts.saved[1]!.content)).toMatchObject({ address: 'https://e.com/canonical' });
  });

  it.each(['bookmark', 'screenshot', 'fullScreenshot', 'download', 'html', 'complete'] as const)(
    'is not saved in place of the one the user saw (%s)',
    async (action) => {
      const parts = fakeParts();
      openPage(ARTICLE);
      capture(() => {});
      vi.mocked(captureFullPage).mockClear();
      const name = { title: 'About Version', tags: [] };
      const seen = request({ action, ...name, url: 'chrome://version/' });
      expect(await runJob(seen, parts)).toEqual(CHANGED);
      expect(parts.saved).toEqual([]);
      expect(captureFullPage).not.toHaveBeenCalled();
      expect(parts.idleWhenClosing).toEqual([true]);
    },
  );

  it('may only be at another place in the page the user saw', async () => {
    const parts = fakeParts();
    openPage(ARTICLE, { url: 'https://e.com/a#two' });
    const seen = request({ action: 'bookmark', url: 'https://e.com/a#one' });
    expect((await runJob(seen, parts)).ok).toBe(true);
    expect(bookmarkIn(parts.saved[0]!.content)).toMatchObject({ address: 'https://e.com/a#two' });
  });

  it('is not waited for if a bookmark has a title and tags', async () => {
    const parts = fakeParts();
    const page = openPage(ARTICLE);
    await runJob(request({ action: 'bookmark', title: 'Mine', tags: [] }), parts);
    expect(page.run).not.toHaveBeenCalled();
    expect(parts.saved[0]!.name).toBe('Mine.html');
  });

  it('does not change the bookmark of a page read before', async () => {
    const parts = fakeParts();
    openPage(PLAIN, OTHER);
    const page = { html: ARTICLE, url: 'https://e.com/before', title: 'Before' };
    const captured = { id: await parts.workspace.putPage(page), kind: 'page' } as const;
    await runJob(request({ action: 'bookmark', captured, title: 'Mine', tags: [] }), parts);
    expect(bookmarkIn(parts.saved[0]!.content)).toMatchObject({ address: 'https://e.com/before' });
  });

  it('gets a bookmark with the title and address of one page', async () => {
    const parts = fakeParts();
    goOnAfter(openPage(ARTICLE));
    await runJob(request({ action: 'bookmark' }), parts);
    // Those from when it was asked for
    expect(parts.saved[0]!.name).toBe('How to keep web pages.html');
    expect(bookmarkIn(parts.saved[0]!.content)).toMatchObject({ address: 'https://e.com/a/page.html' });
  });

  it('is not captured in place of the page read before', async () => {
    const parts = fakeParts();
    openPage(PLAIN);
    const saveAsMHTML = capture(() => {});
    const page = { html: ARTICLE, url: 'https://e.com/before', title: 'Before' };
    const captured = { id: await parts.workspace.putPage(page), kind: 'page' } as const;
    expect(await runJob(request({ action: 'complete', captured }), parts)).toEqual(CHANGED);
    expect(saveAsMHTML).not.toHaveBeenCalled();
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('is noticed after capturing it, and before capturing it again', async () => {
    const parts = fakeParts();
    let page = openPage(ARTICLE);
    let saveAsMHTML = capture(() => Object.assign(page.state, OTHER));
    expect(await runJob(request({ action: 'complete' }), parts)).toEqual(CHANGED);
    // Chrome may also fail because of that.
    page = openPage(ARTICLE);
    capture(() => Object.assign(page.state, OTHER), null);
    expect(await runJob(request({ action: 'complete' }), parts)).toEqual(CHANGED);
    page = openPage(ARTICLE);
    saveAsMHTML = capture(() => Object.assign(page.state, OTHER));
    vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (this: FileReader) {
      Object.defineProperty(this, 'error', { value: new DOMException('Gone', 'NotFoundError') });
      this.onerror!({} as never);
    });
    expect(await runJob(request({ action: 'complete' }), parts)).toEqual(CHANGED);
    expect(saveAsMHTML).toHaveBeenCalledTimes(1);
    expect(parts.saved).toEqual([]);
  });

  it.each([
    ['https://e.com/a#one', 'https://e.com/a#two', true],
    ['https://e.com/a', 'https://e.com/a#two', true],
    ['https://user:secret@e.com/a', 'https://e.com/a', true],
    ['https://e.com/a#/one', 'https://e.com/a#/two', false],
    ['https://e.com/a', 'https://e.com/a#!two', false],
    ['https://e.com/a#!one', 'https://e.com/a#!two', false],
    ['https://e.com/a#inbox/One', 'https://e.com/a#inbox/Two', false],
    // A page does not see the text that the browser was told to highlight.
    ['https://e.com/a', 'https://e.com/a#:~:text=either/or!', true],
    ['https://e.com/a#/one', 'https://e.com/a#/one:~:text=x', true],
    ['https://e.com/a#/one', 'https://e.com/a#/two:~:text=x', false],
    ['https://e.com/a?1', 'https://e.com/a?2', false],
  ])('%s and %s are one page: %s', async (first, second, same) => {
    const parts = fakeParts();
    const page = openPage(ARTICLE, { url: first });
    capture(() => (page.state.url = second));
    expect((await runJob(request({ action: 'complete' }), parts)).ok).toBe(same);
  });
});

describe('a job that is replaced', () => {
  const CANCELLED = { ok: false, error: 'cancelled' };

  it.each(['html', 'complete', 'bookmark'] as const)(
    'ends at once if it waits for the page (%s)',
    async (action) => {
      const parts = fakeParts();
      const page = openPage(ARTICLE);
      const loading = Promise.withResolvers<never>();
      page.run.mockImplementation((() => loading.promise) as never);
      const { signal, abort } = abortable();
      const job = runJob(request({ action }), parts, undefined, signal);
      await vi.waitFor(() => expect(page.run).toHaveBeenCalled());
      abort();
      expect(await job).toEqual(CANCELLED);
      loading.reject(new Error('Nobody is interested any more'));
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(parts.saved).toEqual([]);
      expect(parts.idleWhenClosing).toEqual([true]);
      expect(warn).not.toHaveBeenCalled();
    },
  );

  it('does not begin if that happens before', async () => {
    const parts = fakeParts();
    const { run } = openPage(ARTICLE);
    const { signal, abort } = abortable();
    const job = runJob(request({}), parts, undefined, signal);
    abort();
    expect(await job).toEqual(CANCELLED);
    expect(run).not.toHaveBeenCalled();
  });

  it('is finished once it has the page', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const { signal, abort } = abortable();
    const convert = parts.workspace.convert;
    parts.workspace.convert = (...args) => (abort(), convert(...args));
    expect((await runJob(request({}), parts, undefined, signal)).ok).toBe(true);
    expect(parts.saved).toHaveLength(1);
  });

  function abortable() {
    const controller = new AbortController();
    return { signal: controller.signal, abort: () => controller.abort() };
  }
});

describe('image', () => {
  const SITE = 'https://img.e.com/';
  const image = (targetUrl: string | undefined, more: Partial<ClipRequest> = {}) =>
    request({ action: 'image', source: { ...SOURCE, frameId: 4, targetUrl }, ...more });

  /** The workspace gets every image. `seen` has the addresses, `incognito` how each was asked for. */
  function withImages() {
    const parts = fakeParts();
    const seen: string[] = [];
    const incognito: boolean[] = [];
    parts.workspace.fetchImage = async (url, options) => {
      seen.push(url);
      incognito.push(options.incognito);
      return parts.workspace.putFile({ base64: 'QUI=', mime: 'image/webp', extension: 'webp' });
    };
    return { ...parts, seen, incognito };
  }

  it.each([
    ['a/photo.png', 'photo.webp'],
    ['a/My%20summer%20%E7%8C%AB.jpeg?w=100#x', 'My summer 猫.webp'],
    ['a/no-extension', 'no-extension.webp'],
    ['a/photo.v2.png', 'photo.v2.webp'],
    ['a/v1.2.png', 'v1.2.webp'],
    ['a/IMG_2024.01.15.jpg', 'IMG_2024.01.15.webp'],
    ['a/logo.min.svg', 'logo.min.webp'],
    ['a/broken%zz.png', 'broken-zz.webp'],
    ['a/..%2F..%2Fetc%2Fpasswd.png', '-..-etc-passwd.webp'],
    ['a/%F0%9F%91%A9%E2%80%8D%F0%9F%91%A7.png', '👩👧.webp'],
    ['a/CON.png', 'CON_.webp'],
    // Without a name, that of the page.
    ['', 'How to keep web pages.webp'],
    ['a/', 'How to keep web pages.webp'],
    ['a/.png', 'How to keep web pages.webp'],
    ['a/%20.png', 'How to keep web pages.webp'],
  ])('of %s is called %s, with the extension of what it is', async (path, name) => {
    const parts = withImages();
    openPage(ARTICLE);
    const result = await runJob(image(SITE + path), parts);
    expect(result).toEqual({ ok: true, fileName: name });
    expect(parts.saved).toMatchObject([{ name, extension: 'webp', content: 'AB', options: SAVED_AT }]);
    expect(parts.seen).toEqual([SITE + path]);
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('has the tags of the page as a page has them', async () => {
    const parts = withImages();
    const { run } = openPage(ARTICLE, { url: MAP_URL });
    await runJob(image(`${SITE}a.png`), parts);
    await saveSetting('enableAutoTagging', true);
    await runJob(image(`${SITE}a.png`), parts);
    await runJob(image(`${SITE}a.png`, { title: 'Mine', tags: ['a1'] }), parts);
    expect(parts.saved.map(({ name }) => name)).toEqual([
      'a [8FWH4HRF+37].webp',
      'a [8FWH4HRF+37 clipping web-archive tagging].webp',
      'Mine [a1].webp',
    ]);
    // Of the whole page, not of the frame with the image.
    expect(run.mock.calls.map(([{ target }]) => target)).toEqual([{ tabId: 7, frameIds: [0] }]);
  });

  it('without a name of its own has the title of the page as pages have it', async () => {
    const parts = withImages();
    openPage(PLAIN.replace('Real title', 'report.pdf'));
    expect(await runJob(image(SITE), parts)).toEqual({ ok: true, fileName: 'report.webp' });
    expect(await runJob(image(SITE, { title: 'Mine v1.2' }), parts)).toEqual({ ok: true, fileName: 'Mine v1.2.webp' });
  });

  it('of a private window is loaded as one', async () => {
    const parts = withImages();
    openPage(ARTICLE);
    await runJob(image(`${SITE}a.png`), parts);
    openPage(ARTICLE, { incognito: true });
    await runJob(image(`${SITE}a.png`), parts);
    expect(parts.incognito).toEqual([false, true]);
  });

  it('does not wait for the page if its own name is enough', async () => {
    const parts = withImages();
    const { run } = openPage(ARTICLE);
    await runJob(image(`${SITE}a.png`), parts);
    expect(run).not.toHaveBeenCalled();
  });

  it('in the address itself is taken from there, however long that is', async () => {
    const parts = withImages();
    openPage(ARTICLE);
    const address = `data:image/webp;base64,${'QUJD'.repeat(1_000_000)}`;
    expect(await runJob(image(address), parts)).toEqual({ ok: true, fileName: 'How to keep web pages.webp' });
    expect(parts.seen[0] === address).toBe(true);
  });

  it('made by a script of the page is read in the frame that was clicked', async () => {
    const parts = withImages();
    const { run } = openPage(ARTICLE);
    const address = 'blob:https://frame.e.com/0b5a-11';
    vi.stubGlobal('fetch', vi.fn(async () => ({ blob: async () => new Blob(['AB'], { type: 'image/png' }) })));
    const result = await runJob(image(address), parts);
    vi.unstubAllGlobals();
    // The last part of its address is only a number.
    expect(result).toEqual({ ok: true, fileName: 'How to keep web pages.webp' });
    expect(parts.seen).toEqual(['data:image/png;base64,QUI=']);
    expect(run.mock.calls.at(-1)![0]).toMatchObject({
      target: { tabId: 7, frameIds: [4] },
      args: [address],
      injectImmediately: true,
    });
  });

  it('that the page has given up already fails', async () => {
    const parts = withImages();
    openPage(ARTICLE);
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
    const result = await runJob(image('blob:https://e.com/1'), parts);
    vi.unstubAllGlobals();
    expect(result).toEqual({ ok: false, error: 'imageFailed' });
  });

  it('that went away with its page fails for that reason', async () => {
    const parts = withImages();
    const { state } = openPage(ARTICLE);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        state.url = 'https://e.com/next';
        throw new TypeError('Failed to fetch');
      }),
    );
    const result = await runJob(image('blob:https://e.com/1'), parts);
    vi.unstubAllGlobals();
    expect(result).toEqual({ ok: false, error: 'tabChanged' });
  });

  it('on disk is saved by its address, but only from a page that is there as well', async () => {
    const parts = withImages();
    vi.spyOn(browser.extension, 'isAllowedFileSchemeAccess').mockResolvedValue(true as never);
    openPage(ARTICLE, { url: 'file:///a/page.html' });
    expect(await runJob(image('file:///a/Shelf%201.PNG'), parts)).toEqual({ ok: true, fileName: 'Shelf 1.png' });
    expect(parts.saved).toEqual([{ url: 'file:///a/Shelf%201.PNG', name: 'Shelf 1.png', options: SAVED_AT }]);
    // Not to be seen from its address
    expect(await runJob(image('file:///a/passwd'), parts)).toEqual({ ok: false, error: 'imageFailed' });
    openPage(ARTICLE);
    expect(await runJob(image('file:///a/b.png'), parts)).toEqual({ ok: false, error: 'imageFailed' });
    expect(parts.saved).toHaveLength(1);
    expect(parts.seen).toEqual([]);
  });

  it('on disk needs the switch for local files', async () => {
    const parts = withImages();
    vi.spyOn(browser.extension, 'isAllowedFileSchemeAccess').mockResolvedValue(false as never);
    openPage(ARTICLE, { url: 'file:///a/page.html' });
    expect(await runJob(image('file:///a/b.png'), parts)).toEqual({ ok: false, error: 'fileAccess' });
  });

  it.each([undefined, '', 'ftp://e.com/a.png', 'chrome://favicon/a.png', 'javascript:alert(1)', 'x'])(
    'fails without an address that can be loaded (%s)',
    async (address) => {
      const parts = withImages();
      openPage(ARTICLE);
      expect(await runJob(image(address), parts)).toEqual({ ok: false, error: 'imageFailed' });
      expect(parts.seen).toEqual([]);
    },
  );

  it('says so if the user has taken away the access to its site', async () => {
    const parts = withImages();
    openPage(ARTICLE);
    parts.workspace.fetchImage = async () => {
      throw new ClipError('imageFailed');
    };
    expect(await runJob(image(`${SITE}a.png`), parts)).toEqual({ ok: false, error: 'imageFailed' });
    const contains = vi.mocked(browser.permissions.contains).mockImplementation((async () => false) as never);
    expect(await runJob(image(`${SITE}a.png`), parts)).toEqual({ ok: false, error: 'noAccess' });
    expect(contains).toHaveBeenLastCalledWith({ origins: ['https://img.e.com/*'] });
    expect(parts.idleWhenClosing).toEqual([true, true]);
  });
});

describe('link', () => {
  const link = (source: Partial<ClipRequest['source']>, more: Partial<ClipRequest> = {}) =>
    request({ action: 'linkBookmark', source: { ...SOURCE, frameId: 4, ...source }, ...more });
  const TARGET = 'https://other.org/a?b=1&c=2';

  it('becomes a bookmark of its target, named after its text, without a picture', async () => {
    const parts = fakeParts();
    const capture = takePicture();
    openPage(`<html><body><a href="${TARGET}">Read <i>more</i></a></body></html>`);
    const result = await runJob(link({ targetUrl: TARGET }), parts);
    expect(result).toEqual({ ok: true, fileName: 'Read more.html' });
    expect(parts.saved).toMatchObject([{ options: SAVED_AT }]);
    expect(bookmarkIn(parts.saved[0]!.content)).toEqual({ address: TARGET });
    expect(capture).not.toHaveBeenCalled();
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('has the text that the browser gave', async () => {
    const parts = fakeParts();
    const { run } = openPage(`<html><body><a href="${TARGET}">Other</a></body></html>`);
    const linkText = ' Line one\n\tline <b>two</b> ';
    await runJob(link({ targetUrl: TARGET, linkText }), parts);
    expect(parts.saved[0]!.name).toBe('Line one line -b-two--b-.html');
    expect(run).not.toHaveBeenCalled();
  });

  it.each([
    ['example.com', 'example.com.html'],
    ['Release 5.0', 'Release 5.0.html'],
    // As a page with this title
    ['report.pdf', 'report.html'],
  ])('named "%s" is called %s', async (linkText, name) => {
    const parts = fakeParts();
    openPage(ARTICLE);
    expect(await runJob(link({ targetUrl: TARGET, linkText }), parts)).toEqual({ ok: true, fileName: name });
  });

  // For a link without text, Firefox gives its address in place of the text.
  it.each([undefined, 'http://anna:pa55wort@e.com/a'])(
    'without text is saved without the login in its address (%s)',
    async (linkText) => {
      const parts = fakeParts();
      openPage(ARTICLE);
      const targetUrl = 'http://anna:pa55wort@e.com/a';
      const result = await runJob(link({ targetUrl, linkText }), parts);
      expect(result).toEqual({ ok: true, fileName: linkText ? 'http---e.com-a.html' : 'e.com-a.html' });
      expect(await parts.saved[0]!.content).not.toMatch(/anna|pa55wort/);
      expect(bookmarkIn(parts.saved[0]!.content)).toEqual({ address: 'http://e.com/a' });
    },
  );

  it('to a local file is only saved from a local page', async () => {
    const parts = fakeParts();
    const file = link({ targetUrl: 'FILE://evil.example/share/x.exe', linkText: 'Read the report' });
    openPage(ARTICLE);
    expect(await runJob(file, parts)).toEqual({ ok: false, error: 'localLink' });
    expect(parts.saved).toEqual([]);
    openPage(ARTICLE, { url: 'file:///a/page.html' });
    const own = link({ targetUrl: 'file:///a/next.html', linkText: 'Next' });
    expect(await runJob(own, parts)).toEqual({ ok: true, fileName: 'Next.html' });
  });

  it('has no tags of the page, but the place its target shows', async () => {
    await saveSetting('enableAutoTagging', true);
    const parts = fakeParts();
    openPage(ARTICLE, { url: MAP_URL });
    await runJob(link({ targetUrl: TARGET, linkText: 'Plain' }), parts);
    openPage(ARTICLE);
    await runJob(link({ targetUrl: MAP_URL, linkText: 'Map' }), parts);
    await runJob(link({ targetUrl: MAP_URL, linkText: 'Map' }, { title: 'Mine', tags: ['a1'] }), parts);
    expect(parts.saved.map(({ name }) => name)).toEqual([
      'Plain.html',
      'Map [8FWH4HRF+37].html',
      'Mine [a1].html',
    ]);
  });

  it('is a small page with its text as the heading', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    await runJob(link({ targetUrl: TARGET, linkText: 'Read <i>more</i>' }), parts);
    expect(parts.saved[0]!.name).toBe('Read -i-more--i-.html');
    const doc = new DOMParser().parseFromString(parts.saved[0]!.content!, 'text/html');
    expect(doc.querySelector('h1 > a')!.textContent).toBe('Read <i>more</i>');
    expect(doc.querySelector('h1 > a')!.getAttribute('href')).toBe(TARGET);
    expect(doc.querySelector('img')).toBeNull();
  });
});

describe('a selection asked for', () => {
  const select = (request_: Partial<ClipRequest> = {}) =>
    request({ action: 'markdown', content: 'selection', ...request_ });
  const FIELD = '<html><body><p>Around</p><textarea>Not this\n\nFirst <b>line</b>\nsecond\n\nthird, not this</textarea></body></html>';

  beforeEach(() => saveSetting('enableFrontMatter', false));

  it('can be in a text field, where it is text and no HTML', async () => {
    const parts = fakeParts();
    openPage(FIELD);
    const field = document.querySelector('textarea')!;
    field.focus();
    field.setSelectionRange(field.value.indexOf('First'), field.value.indexOf(', not this'));
    await runJob(select(), parts);
    await runJob(select({ action: 'html' }), parts);
    expect(parts.saved[0]!.content).toBe('First \\<b>line\\</b>  \nsecond\n\nthird');
    expect(parts.saved[1]!.content).toContain('<p>First &lt;b&gt;line&lt;/b&gt;<br>second</p><p>third</p>');
  });

  it('does not wait for a page that is still loading', async () => {
    const parts = fakeParts();
    const { run } = openPage(PLAIN);
    getSelection()!.selectAllChildren(document.body);
    await runJob(select(), parts);
    await runJob(request({ content: 'auto' }), parts);
    expect(run.mock.calls.map(([{ injectImmediately = false }]) => injectImmediately)).toEqual([true, false]);
  });

  it('never becomes the whole page if there is none any more', async () => {
    const parts = fakeParts();
    openPage(FIELD);
    expect(await runJob(select(), parts)).toEqual({ ok: false, error: 'convertFailed' });
    openPage('<html><body><p>Around</p><input type="password" value="secret"></body></html>');
    document.querySelector('input')!.select();
    expect(await runJob(select(), parts)).toEqual({ ok: false, error: 'convertFailed' });
    expect(parts.saved).toEqual([]);
    expect(parts.idleWhenClosing).toEqual([true, true]);
  });
});

describe('a page that never finishes loading', () => {
  /** A job on such a page, and the function that lets time pass. */
  async function save(more: Partial<ClipRequest>) {
    const parts = fakeParts();
    const { run } = openPage(ARTICLE, { title: 'Tab title' });
    run.mockReturnValue(new Promise(() => {}) as never);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    let result: unknown;
    const saving = runJob(request(more), parts).then((value) => (result = value));
    while (!run.mock.calls.length) await new Promise((resolve) => setImmediate(resolve));
    const pass = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms);
      return result;
    };
    return { parts, pass, saving };
  }

  it('still gets a bookmark after a while, with the title of the tab', async () => {
    const { pass, saving } = await save({ action: 'bookmark' });
    await pass(5_000);
    vi.useRealTimers();
    expect(await saving).toEqual({ ok: true, fileName: 'Tab title.html' });
  });

  it('gives a reason after 2 minutes if its content is needed', async () => {
    const { parts, pass } = await save({ action: 'html', content: 'simplified' });
    expect(await pass(119_000)).toBeUndefined();
    expect(await pass(1_000)).toEqual({ ok: false, error: 'captureFailed' });
    expect(parts.idleWhenClosing).toEqual([true]);
  });
});

describe('file shown in the tab', () => {
  it('is downloaded from its address', async () => {
    const parts = fakeParts();
    const url = 'https://e.com/files/Report.PDF?page=1#2';
    protectPage(url, 'Report');
    const result = await runJob(request({ action: 'download' }), parts);
    expect(result).toEqual({ ok: true, fileName: 'Report.pdf' });
    expect(parts.saved).toEqual([{ url, name: 'Report.pdf', options: SAVED_AT }]);
  });

  it.each(['mp4', 'mp3', 'ogv', 'pdf'])('has its ending once, also if that is in the title (%s)', async (ending) => {
    const parts = fakeParts();
    protectPage(`https://e.com/film.${ending}`, `film.${ending}`);
    const result = await runJob(request({ action: 'download' }), parts);
    expect(result).toEqual({ ok: true, fileName: `film.${ending}` });
  });

  describe('in a private window', () => {
    const URL_ = 'https://e.com/files/Report.PDF?page=1#2';
    const PRIVATE = { ...SAVED_AT, incognito: true };
    const download = request({ action: 'download' });
    /** The workspace with this file on the web. */
    function openPrivate(url = URL_) {
      const parts = fakeParts();
      const load = vi.spyOn(parts.workspace, 'fetchPrivately').mockImplementation((_url, extension) =>
        parts.workspace.putFile({ base64: btoa('PDF'), mime: 'application/pdf', extension }),
      );
      protectPage(url, 'Report').state.incognito = true;
      return { parts, load };
    }

    it('is loaded by the extension in Chrome, which has other cookies for downloads', async () => {
      const { parts, load } = openPrivate();
      expect(await runJob(download, parts)).toEqual({ ok: true, fileName: 'Report.pdf' });
      expect(load.mock.calls).toEqual([[URL_, 'pdf']]);
      expect(parts.saved).toEqual([
        { name: 'Report.pdf', options: PRIVATE, extension: 'pdf', content: 'PDF' },
      ]);
      expect(parts.idleWhenClosing).toEqual([true]);
    });

    it('is never downloaded with them if that fails', async () => {
      const { parts, load } = openPrivate();
      load.mockRejectedValue(new ClipError('saveFailed'));
      expect(await runJob(download, parts)).toEqual({ ok: false, error: 'saveFailed' });
      vi.mocked(browser.permissions.contains).mockImplementation((async () => false) as never);
      expect(await runJob(download, parts)).toEqual({ ok: false, error: 'noAccess' });
      expect(parts.saved).toEqual([]);
    });

    it.each([
      ['Firefox, which has the right ones', 'firefox', URL_],
      ['Chrome if it is on the disk', 'chrome', 'file:///Users/me/Report.pdf'],
    ])('is left to %s', async (_what, name, url) => {
      vi.stubEnv('BROWSER', name);
      const { parts, load } = openPrivate(url);
      expect(await runJob(download, parts)).toEqual({ ok: true, fileName: 'Report.pdf' });
      expect(load).not.toHaveBeenCalled();
      expect(parts.saved).toEqual([{ url, name: 'Report.pdf', options: PRIVATE }]);
    });
  });
});

describe('result', () => {
  it('is cancelled if the user does so, which is no failure', async () => {
    const parts = fakeParts(async () => 'cancelled');
    openPage(ARTICLE);
    for (const action of ['html', 'bookmark', 'download'] as const)
      expect(await runJob(request({ action }), parts)).toEqual({ ok: false, error: 'cancelled' });
    expect(warn).not.toHaveBeenCalled();
    expect(parts.idleWhenClosing).toEqual([true, true, true]);
  });

  it('is convertFailed for an unexpected error', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    parts.workspace.convert = async () => {
      throw new Error('Boom');
    };
    expect(await runJob(request({}), parts)).toEqual({ ok: false, error: 'convertFailed' });
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('is convertFailed for what cannot be saved yet, and nothing stays held', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const file = await parts.workspace.putFile({ base64: 'QUI=', mime: 'image/png', extension: 'png' });
    const captured = { id: file.id, kind: 'file' } as const;
    const result = await runJob(request({ action: 'unknown' as never, captured }), parts);
    expect(result).toEqual({ ok: false, error: 'convertFailed' });
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('is tabChanged if the tab was closed before anything was read', async () => {
    const parts = fakeParts();
    vi.spyOn(browser.tabs, 'get').mockRejectedValue(new Error('No tab with id: 7.'));
    for (const action of ['html', 'bookmark'] as const)
      expect(await runJob(request({ action }), parts)).toEqual({ ok: false, error: 'tabChanged' });
    expect(parts.saved).toEqual([]);
  });

  it('is saveFailed if the file cannot be written', async () => {
    const parts = fakeParts(async () => {
      throw new ClipError('saveFailed', new Error('FILE_FAILED at /a/b'), 'FILE_FAILED');
    });
    openPage(ARTICLE);
    const failure = { ok: false, error: 'saveFailed', detail: 'FILE_FAILED' };
    expect(await runJob(request({}), parts)).toEqual(failure);
    // All of it can be read in the console, without opening an object.
    const reason = 'Saving failed (html): ClipError: saveFailed, because of Error: FILE_FAILED at /a/b';
    expect(warn).toHaveBeenCalledWith(reason, expect.any(ClipError));
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('does not depend on the cleaning up', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    parts.workspace.release = async () => {
      throw new Error('The workspace did not answer');
    };
    parts.closeWorkspaceIfIdle.mockRejectedValue(new Error('Gone'));
    parts.writer.writeFile = async () => 'saved';
    expect((await runJob(request({}), parts)).ok).toBe(true);
    expect(parts.closeWorkspaceIfIdle).toHaveBeenCalledTimes(1);
  });
});

it('keeps the background alive while a job runs, and only then', async () => {
  let finish!: (outcome: 'saved') => void;
  const parts = fakeParts(() => new Promise((resolve) => (finish = resolve)));
  openPage(ARTICLE);
  const ping = vi
    .spyOn(browser.runtime, 'getPlatformInfo')
    .mockImplementation((async () => ({})) as never);
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const job = runJob(request({}), parts);
  await vi.waitFor(() => expect(parts.saved).toHaveLength(1));
  // Both browsers stop it after 30 s in which nothing is called.
  vi.advanceTimersByTime(29_000);
  expect(ping).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(60_000);
  const pings = ping.mock.calls.length;
  expect(pings).toBeGreaterThanOrEqual(4);
  finish('saved');
  await job;
  vi.advanceTimersByTime(60_000);
  expect(ping).toHaveBeenCalledTimes(pings);
});

it('keeps its page however long the job waits, and only then', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
  vi.spyOn(browser.runtime, 'getPlatformInfo').mockImplementation((async () => ({})) as never);
  const picture = Promise.withResolvers<string>();
  vi.spyOn(browser.tabs, 'captureVisibleTab').mockImplementation((() => picture.promise) as never);
  const parts = fakeParts();
  openPage(ARTICLE);
  const page = { html: ARTICLE, url: 'https://e.com/a/page.html', title: 'Read before' };
  const captured = { id: await parts.workspace.putPage(page), kind: 'page' } as const;
  // As if the capture had to wait for its turn
  vi.mocked(browser.tabs.get).mockImplementationOnce((async () => {
    await new Promise((resolve) => setTimeout(resolve, 900_000));
    return { id: 7, windowId: 3, active: true, incognito: false, url: page.url };
  }) as never);
  const job = runJob(request({ captured }), parts);
  await vi.advanceTimersByTimeAsync(900_000);
  picture.resolve(SHOT);
  await vi.advanceTimersByTimeAsync(5_000);
  expect((await job).ok).toBe(true);
  expect(parts.idleWhenClosing).toEqual([true]);
  expect(vi.getTimerCount()).toBe(0);
});

it('does not open the workspace again by asking it to keep a page', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  vi.spyOn(browser.runtime, 'getPlatformInfo').mockImplementation((async () => ({})) as never);
  let finish!: (outcome: 'saved') => void;
  const parts = fakeParts(() => new Promise((resolve) => (finish = resolve)));
  openPage(ARTICLE);
  const asked = Promise.withResolvers<void>();
  const keep = vi.spyOn(parts.workspace, 'keep').mockReturnValue(asked.promise);
  const convert = parts.workspace.convert;
  parts.workspace.convert = (...args) => {
    vi.advanceTimersByTime(20_000);
    return convert(...args);
  };
  const job = runJob(request({}), parts);
  await vi.waitFor(() => expect(parts.saved).toHaveLength(1));
  finish('saved');
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(keep).toHaveBeenCalledTimes(1);
  // It would come after this and find the hidden page closed.
  expect(parts.closeWorkspaceIfIdle).not.toHaveBeenCalled();
  asked.reject(new Error('The workspace did not answer'));
  expect((await job).ok).toBe(true);
  expect(parts.idleWhenClosing).toEqual([true]);
  vi.advanceTimersByTime(60_000);
  expect(keep).toHaveBeenCalledTimes(1);
});

describe('what was captured for a window', () => {
  const closeTab = () => {
    const page = openPage('');
    vi.mocked(browser.tabs.get).mockRejectedValue(new Error('No tab with id: 7.'));
    return page;
  };
  const FILE = { base64: 'QUI=', mime: 'image/png', extension: 'png', expires: true };

  it.each(['screenshot', 'fullScreenshot', 'image', 'complete'] as const)(
    'is saved as it is under the chosen name, also if the tab is closed (%s)',
    async (action) => {
      const parts = fakeParts();
      const { run } = closeTab();
      const capture = takePicture();
      const captured = { id: (await parts.workspace.putFile(FILE)).id, kind: 'file' } as const;
      const source = { ...SOURCE, incognito: false };
      const result = await runJob(request({ action, source, captured, title: 'Mine', tags: ['a1'] }), parts);
      // The tags of a screenshot were there to be edited, and are not added again.
      expect(result).toEqual({ ok: true, fileName: 'Mine [a1].png' });
      expect(parts.saved).toMatchObject([{ content: 'AB', options: { incognito: false } }]);
      expect(run).not.toHaveBeenCalled();
      expect(capture).not.toHaveBeenCalled();
      expect(parts.idleWhenClosing).toEqual([true]);
    },
  );

  it.each([[['QUI=']], [['QUJD', 'REVG']]])('can come with the request (%j)', async (sentParts) => {
    const parts = fakeParts();
    closeTab();
    const source = { ...SOURCE, incognito: false };
    const file = { parts: sentParts, mime: 'image/png', extension: 'png' };
    const result = await runJob(request({ action: 'screenshot', source, title: 'Mine', tags: [] }), parts, { file });
    expect(result).toEqual({ ok: true, fileName: 'Mine.png' });
    expect(parts.saved).toMatchObject([{ content: sentParts.map(atob).join('') }]);
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('keeps all of its name', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    for (const action of ['image', 'complete'] as const) {
      const captured = { id: (await parts.workspace.putFile(FILE)).id, kind: 'file' } as const;
      await runJob(request({ action, captured, title: 'Release 5.0', tags: [] }), parts);
    }
    expect(parts.saved.map(({ name }) => name)).toEqual(['Release 5.0.png', 'Release 5.0.png']);
  });

  it('is not given up while the Save As window is open', async () => {
    const decision = Promise.withResolvers<'saved'>();
    const parts = fakeParts(() => decision.promise);
    openPage(ARTICLE);
    const file = await parts.workspace.putFile(FILE);
    const claim = vi.spyOn(parts.workspace, 'claimFile');
    const captured = { id: file.id, kind: 'file' } as const;
    const job = runJob(request({ action: 'image', captured, title: 'Mine', tags: [] }), parts);
    await vi.waitFor(() => expect(parts.saved).toHaveLength(1));
    expect(claim).toHaveBeenCalledWith(file.id);
    expect(await parts.workspace.isIdle()).toBe(false);
    decision.resolve('saved');
    expect((await job).ok).toBe(true);
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('gives an error if it is not there any more', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const captured = { id: 'gone', kind: 'file' } as const;
    const result = await runJob(request({ action: 'image', captured, title: 'Mine', tags: [] }), parts);
    expect(result).toEqual({ ok: false, error: 'convertFailed' });
  });

  const hold = async (parts: ReturnType<typeof fakeParts>, page: Partial<CapturedPage>) =>
    ({ id: await parts.workspace.putPage({ html: '', url: '', title: '', ...page }), kind: 'page' }) as const;

  it('can be a link, whose address is only there', async () => {
    const parts = fakeParts();
    const { run } = closeTab();
    // Whether the click was allowed to name it was checked before.
    for (const url of ['https://other.org/b', 'file:///b.html']) {
      const captured = await hold(parts, { url, title: 'B' });
      const source = { ...SOURCE, incognito: false };
      await runJob(request({ action: 'linkBookmark', source, captured, title: 'Mine', tags: ['a1'] }), parts);
    }
    expect(parts.saved.map(({ name }) => name)).toEqual(['Mine [a1].html', 'Mine [a1].html']);
    expect(bookmarkIn(parts.saved[0]!.content)).toMatchObject({ address: 'https://other.org/b' });
    expect(bookmarkIn(parts.saved[1]!.content)).toMatchObject({ address: 'file:///b.html' });
    expect(run).not.toHaveBeenCalled();
  });

  it('can be an image on disk, which has to be named by a local page', async () => {
    const parts = fakeParts();
    closeTab();
    vi.spyOn(browser.extension, 'isAllowedFileSchemeAccess').mockResolvedValue(true as never);
    const source = { ...SOURCE, incognito: false, targetUrl: 'file:///b.png' };
    const name = { title: 'Mine', tags: [] };
    const save = async (url: string) => {
      const captured = await hold(parts, { url });
      return runJob(request({ action: 'image', source, captured, ...name }), parts);
    };
    expect(await save('file:///a.html')).toEqual({ ok: true, fileName: 'Mine.png' });
    expect(parts.saved[0]!.url).toBe('file:///b.png');
    expect(await save('https://e.com/')).toEqual({ ok: false, error: 'imageFailed' });
  });

  it.each([true, false])('is of a private window or not (%s), also if the tab is gone', async (incognito) => {
    const parts = fakeParts();
    closeTab();
    vi.spyOn(browser.extension, 'isAllowedIncognitoAccess').mockResolvedValue(!incognito as never);
    const captured = await hold(parts, { html: ARTICLE });
    await runJob(request({ source: { ...SOURCE, incognito }, captured }), parts);
    expect(parts.saved[0]!.options.incognito).toBe(incognito);
  });
});

describe('a page sent along', () => {
  const page: CapturedPage = {
    html: '<html><body><p>From the popup</p></body></html>',
    url: 'https://e.com/a/page.html',
    title: 'Read before',
  };

  it('is saved like one the workspace holds, and freed', async () => {
    const parts = fakeParts();
    const { run } = openPage(ARTICLE);
    const result = await runJob(request({}), parts, { page });
    expect(result).toEqual({ ok: true, fileName: 'Read before.html' });
    expect(parts.saved[0]!.content).toContain('<p>From the popup</p>');
    expect(run).not.toHaveBeenCalled();
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it.each([
    ['bookmark', /^Mine \[a1\]\.html$/],
    ['complete', /^Mine \[a1\]\.mhtml$/],
    ['screenshot', /^Mine \[a1 screenshot e\.com \d{8}\]\.png$/],
    ['fullScreenshot', /^Mine \[a1 screenshot e\.com \d{8}\]\.png$/],
    ['download', /^Mine \[a1\]\.html$/],
  ] as const)('needs no content for this: %s', async (action, name) => {
    await saveSetting('enableAutoTagging', true);
    const parts = fakeParts();
    const { run } = openPage(ARTICLE);
    vi.spyOn(browser.tabs, 'captureVisibleTab').mockImplementation(
      (async () => 'data:image/png;base64,UE5H') as never,
    );
    Object.assign(fakeBrowser, {
      pageCapture: { saveAsMHTML: (_: object, done: (mhtml: Blob) => void) => done(new Blob(['MHTML'])) },
    });
    vi.mocked(captureFullPage).mockImplementation(async () => 'stitch');
    vi.spyOn(parts.workspace, 'finishStitch').mockImplementation(() =>
      parts.workspace.putFile({ base64: 'UE5H', mime: 'image/png', extension: 'png' }),
    );
    const inspect = vi.spyOn(parts.workspace, 'inspect');
    const convert = vi.spyOn(parts.workspace, 'convert');
    const named = request({ action, title: 'Mine', tags: ['a1'] });
    const result = await runJob(named, parts, { page: { ...page, html: '' } });
    expect(result).toEqual({ ok: true, fileName: expect.stringMatching(name) });
    for (const reader of [run, inspect, convert]) expect(reader).not.toHaveBeenCalled();
    expect(warn).not.toHaveBeenCalled();
  });

  it('shows that the tab went on', async () => {
    const parts = fakeParts();
    openPage(ARTICLE, { url: 'https://e.com/next' });
    const result = await runJob(request({ action: 'complete' }), parts, { page });
    expect(result).toEqual({ ok: false, error: 'tabChanged' });
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('gives an error if the workspace cannot take it', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    parts.workspace.putPage = async () => {
      throw new Error('The workspace did not answer');
    };
    expect(await runJob(request({}), parts, { page })).toEqual({ ok: false, error: 'convertFailed' });
    expect(parts.closeWorkspaceIfIdle).toHaveBeenCalledTimes(1);
  });
});
