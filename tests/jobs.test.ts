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
import { saveSetting } from '../src/shared/settings';
import type { CapturedPage, ClipRequest } from '../src/shared/types';
import { ClipError } from '../src/shared/types';
import { createWorkspace } from '../src/workspace/workspace';
import type { SaveOptions, Writer } from '../src/writer/writer';

const ARTICLE = readFileSync('e2e/pages/article.html', 'utf8');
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
  const run = vi.spyOn(browser.scripting, 'executeScript').mockImplementation((async ({
    func,
    args = [],
  }: {
    func: (...args: unknown[]) => unknown;
    args?: unknown[];
  }) => {
    // From its text, as the browser does it.
    const copy = new Function(`return (${func.toString()})(...arguments)`);
    return [{ frameId: 0, result: copy(...args) }];
  }) as never);
  return { state, run };
}

function protectPage(url: string, title: string) {
  const page = openPage('', { url, title });
  page.run.mockRejectedValue(new Error('Cannot access this page'));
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
beforeEach(() => {
  fakeBrowser.reset();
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

  it('is read from the frame that was clicked, but keeps the address of the tab', async () => {
    const parts = fakeParts();
    const { run } = openPage('<html><body><a href="b.html">b</a></body></html>');
    await runJob(request({ source: { ...SOURCE, frameId: 4 } }), parts);
    expect(run.mock.calls[0]![0].target).toEqual({ tabId: 7, frameIds: [4] });
    expect(parts.saved[0]!.content).toContain('data-sourceurl="https://e.com/a/page.html"');
    // jsdom's page has another address than the tab, as a frame would.
    expect(parts.saved[0]!.content).toContain(`href="${new URL('b.html', document.baseURI)}"`);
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
    const start = '[InternetShortcut]\r\nURL=https://e.com/a/page.html\r\n';
    expect(parts.saved).toMatchObject([
      { name: 'How to keep web pages.url', content: `${start}COMMENT=${SHOT}\r\n` },
      { name: 'How to keep web pages.url', content: start },
    ]);
    expect(capture.mock.calls).toEqual([[3, { format: 'jpeg', quality: 95 }]]);
  });

  it('is saved if the picture fails', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    takePicture().mockRejectedValue(new Error('No access'));
    const result = await runJob(request({ action: 'bookmark' }), parts);
    expect(result.ok).toBe(true);
    expect(parts.saved[0]!.content).toBe('[InternetShortcut]\r\nURL=https://e.com/a/page.html\r\n');
  });

  it("has the tab's title on a protected page", async () => {
    const parts = fakeParts();
    protectPage('chrome://version/', 'About Version');
    const result = await runJob(request({ action: 'bookmark' }), parts);
    expect(result).toEqual({ ok: true, fileName: 'About Version.url' });
    expect(parts.saved[0]!.content).toContain('URL=chrome://version/\r\n');
  });

  it('keeps characters outside Latin', async () => {
    const parts = fakeParts();
    openPage(ARTICLE, { url: 'https://e.com/猫' });
    await runJob(request({ action: 'bookmark' }), parts);
    expect(parts.saved[0]!.content).toContain('URL=https://e.com/猫\r\n');
  });
});

describe('complete page', () => {
  /** Without a result, Chrome explains why in `lastError`. */
  const captureAs = (capture: () => Blob | undefined) => {
    const saveAsMHTML = vi.fn((_target: object, done: (mhtml?: Blob) => void) => done(capture()));
    Object.assign(fakeBrowser, { pageCapture: { saveAsMHTML } });
    return saveAsMHTML;
  };
  const failToRead = function (this: FileReader) {
    Object.defineProperty(this, 'error', { value: new DOMException('Gone', 'NotFoundError') });
    this.onerror!({} as never);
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
    const saveAsMHTML = captureAs(() => undefined);
    const result = await runJob(request({ action: 'complete' }), parts);
    expect(result).toEqual({ ok: false, error: 'restrictedPage' });
    expect(saveAsMHTML).toHaveBeenCalledTimes(1);
  });

  it('is captured again if Chrome deletes its file too early, but not for ever', async () => {
    const parts = fakeParts();
    openPage(ARTICLE);
    const saveAsMHTML = captureAs(() => new Blob(['MHTML']));
    const complete = request({ action: 'complete', title: 'Name', tags: [] });
    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementationOnce(failToRead);
    expect(await runJob(complete, parts)).toEqual({ ok: true, fileName: 'Name.mhtml' });
    expect(saveAsMHTML).toHaveBeenCalledTimes(2);
    read.mockImplementation(failToRead);
    expect(await runJob(complete, parts)).toEqual({ ok: false, error: 'convertFailed' });
    expect(saveAsMHTML).toHaveBeenCalledTimes(7);
  });

  describe('in Firefox', () => {
    const log: string[] = [];
    const dialog = (work: () => Promise<string>) => {
      vi.stubEnv('BROWSER', 'firefox');
      log.length = 0;
      Object.assign(browser.tabs, {
        saveAsPDF: async () => {
          log.push(`dialog for ${document.title}`);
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
      expect(document.title).toBe('How to keep web pages');
      expect(parts.saved).toEqual([]);
    });

    it("restores the page's title if that fails", async () => {
      const parts = fakeParts();
      openPage(ARTICLE);
      dialog(async () => {
        throw new Error('Printing failed');
      });
      const result = await runJob(request({ action: 'complete' }), parts);
      expect(result).toEqual({ ok: false, error: 'pdfFailed' });
      expect(log.at(-1)).toBe('dialog for How to keep web pages.pdf');
      expect(document.title).toBe('How to keep web pages');
    });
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
    const result = await runJob(request({ action: 'screenshot', captured }), parts);
    expect(result).toEqual({ ok: false, error: 'convertFailed' });
    expect(parts.idleWhenClosing).toEqual([true]);
  });

  it('is saveFailed if the file cannot be written', async () => {
    const parts = fakeParts(async () => {
      throw new ClipError('saveFailed');
    });
    openPage(ARTICLE);
    expect(await runJob(request({}), parts)).toEqual({ ok: false, error: 'saveFailed' });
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
