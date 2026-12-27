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

import { toHtml, toMarkdown } from '@tagspaces/clip-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { PendingClip } from '../src/background/clipper-window';
import type { Content } from '../src/background/jobs';
import { readClicked, readPage } from '../src/background/page-reader';
import { ClipError, type CapturedPage, type ClipRequest, type JobResult } from '../src/shared/types';
import { initialState, openedState, withPage } from '../src/ui/clipper-state';
import { mountClipper, mountMessage } from '../src/ui/clipper-view';

// Has tests of its own. The browser tests use the real one.
vi.mock('../src/background/page-reader', () => ({
  readPage: vi.fn(),
  readClicked: vi.fn(),
  isSamePage: (first: string, second: string) => first === second,
}));

// The real ones, but counted.
vi.mock('@tagspaces/clip-core', async (importOriginal) => {
  const core = await importOriginal<typeof import('@tagspaces/clip-core')>();
  return { ...core, toHtml: vi.fn(core.toHtml), toMarkdown: vi.fn(core.toMarkdown) };
});

const PAGE: CapturedPage = { html: '<p>Text</p>', url: 'https://e.com/a', title: 'Page title' };
const start = () =>
  initialState({ source: { tabId: 7, windowId: 3 }, url: PAGE.url, tabTitle: 'Tab title' });

const find = <E extends HTMLElement = HTMLButtonElement>(id: string) =>
  document.getElementById(id) as E;
const message = () => {
  const element = find('previewMessage');
  return element.closest('[hidden]') ? '' : element.textContent;
};

let result: JobResult;
let sent: { type: string; id?: string; page?: CapturedPage }[];
beforeEach(() => {
  fakeBrowser.reset();
  document.body.innerHTML = '<main></main>';
  result = { ok: true, fileName: 'a.html' };
  sent = [];
  vi.mocked(readPage).mockReset().mockResolvedValue(PAGE);
  vi.mocked(readClicked).mockReset().mockResolvedValue(PAGE);
  vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
  vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({
    url: PAGE.url,
    title: 'Tab title',
  })) as never);
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementation((async (each: (typeof sent)[0]) => {
    sent.push(each);
    return each.type === 'run' ? result : undefined;
  }) as never);
  vi.spyOn(browser.permissions, 'contains').mockImplementation((async () => true) as never);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const mount = (state = start()) => mountClipper(document.querySelector('main')!, state);

describe('the preview', () => {
  const POLICY = `default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'`;
  // Trying to have the policy end up somewhere else
  const html = '<html lang="<head>"><head></head><body><p>Text</p><img src="https://e.com/a.png">';

  /** What is first in the head of the preview, and whether the image is there. */
  async function shown(incognito: boolean | undefined, inPrivateWindow = false) {
    Object.assign(browser.extension, { inIncognitoContext: inPrivateWindow });
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, html });
    const source = { tabId: 7, windowId: 3, incognito };
    mount(initialState({ source, url: PAGE.url, tabTitle: '' }));
    const frame = find<HTMLIFrameElement>('preview');
    const policies = [];
    for (const [mode, content] of [['fullPreview', 'https://e.com/a.png"'], ['markdownPreview', '<pre']] as const) {
      await vi.waitFor(() => expect(find(mode).disabled).toBe(false));
      find(mode).click();
      await vi.waitFor(() => expect(frame.srcdoc).toContain(content));
      const first = new DOMParser().parseFromString(frame.srcdoc, 'text/html').head.firstElementChild;
      const isPolicy = first?.getAttribute('http-equiv') === 'Content-Security-Policy';
      policies.push(isPolicy && first.getAttribute('content'));
    }
    return policies;
  }

  it.each([
    ['is private', true],
    ['may be private', undefined],
  ])('loads nothing if the tab %s', async (_what, incognito) => {
    expect(await shown(incognito)).toEqual([POLICY, POLICY]);
  });

  it('loads images if the tab is normal, or the window of the clipper private as well', async () => {
    expect(await shown(false)).toEqual([false, false]);
    expect(await shown(true, true)).toEqual([false, false]);
  });
});

describe('the button to copy', () => {
  const ARTICLE = `<p>${'Readable words, with commas, in a long sentence. '.repeat(12)}</p>`.repeat(3);
  const HTML = `<h2>Heading</h2><p>A <b>bold</b> word</p><img src="/a.png">${ARTICLE}`;
  let write: ReturnType<typeof vi.fn<(items: { parts: Record<string, Blob> }[]) => Promise<void>>>;
  let loading: MutationObserver;
  /** Whether the preview loads what it is given. */
  let loads: boolean;

  /** jsdom loads nothing into the preview, and does not know what of a text is visible. */
  function load(): void {
    const frame = find<HTMLIFrameElement>('preview');
    const doc = frame.contentDocument!;
    doc.open();
    doc.write(frame.srcdoc || '<body>');
    doc.close();
    Object.defineProperty(doc.body, 'innerText', { value: `Seen: ${doc.body.textContent}` });
  }

  beforeEach(() => {
    loads = true;
    loading = new MutationObserver(() => {
      if (loads) load();
    });
    loading.observe(document, { subtree: true, attributeFilter: ['srcdoc'] });
    write = vi.fn(async () => {});
    vi.stubGlobal('ClipboardItem', class {
      constructor(readonly parts: Record<string, Blob>) {}
    });
    Object.defineProperty(navigator, 'clipboard', { value: { write }, configurable: true });
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, html: HTML });
  });
  afterEach(() => {
    loading.disconnect();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  const ready = () => vi.waitFor(() => expect(find('copyPreview').disabled).toBe(false));
  const status = () => find('status').textContent;
  /** What a press puts on the clipboard, by type. */
  async function copied() {
    await ready();
    write.mockClear();
    find('copyPreview').click();
    // Right in the click, else browsers refuse it.
    expect(write).toHaveBeenCalledTimes(1);
    const [items] = write.mock.calls[0]!;
    expect(items).toHaveLength(1);
    const parts = Object.entries(items[0]!.parts);
    for (const [type, blob] of parts) expect(blob.type).toBe(type);
    await vi.waitFor(() => expect(status()).toBe('copiedLabel'));
    return Object.fromEntries(
      await Promise.all(parts.map(async ([type, blob]) => [type, await blob.text()] as const)),
    );
  }

  it('is there for the preview, with a name', async () => {
    mount();
    await ready();
    expect(find('copyPreview').title).toBe('copyTitle');
    expect(find('copyPreview').closest('[hidden]')).toBeNull();
  });

  it('copies what is shown, also right after another choice', async () => {
    mount();
    const simplified = await copied();
    expect(Object.keys(simplified).sort()).toEqual(['text/html', 'text/plain']);
    expect(simplified['text/html']).toContain('A <b>bold</b> word');
    expect(simplified['text/html']).toContain('<img src="https://e.com/a.png">');
    expect(simplified['text/html']).toMatch(/^<!DOCTYPE html>.*<\/html>$/s);
    expect(simplified['text/plain']).toMatch(/^Seen: .*A bold word/s);
    // The title is only added to an article.
    expect(simplified['text/html']).toContain('<h1>Page title</h1>');

    find('markdownPreview').click();
    // What was shown until now can't be copied any more.
    expect(find('copyPreview').disabled).toBe(true);
    const markdown = await copied();
    expect(Object.keys(markdown)).toEqual(['text/plain']);
    expect(markdown['text/plain']).toContain('## Heading\n\nA **bold** word');
    expect(markdown['text/plain']).toContain('![](https://e.com/a.png)');
    expect(markdown['text/plain']).not.toMatch(/^---|<pre/);

    find('fullPreview').click();
    const full = await copied();
    expect(full['text/html']).toContain('A <b>bold</b> word');
    expect(full['text/html']).not.toContain('<h1>');
    expect(full['text/plain']).not.toContain('Page title');
  });

  it('has the page converted only once, for the preview and for copying', async () => {
    const conversions = () => [toHtml, toMarkdown].map((convert) => vi.mocked(convert).mock.calls.length);
    vi.mocked(toHtml).mockClear();
    vi.mocked(toMarkdown).mockClear();
    mount();
    await copied();
    await copied();
    expect(conversions()).toEqual([1, 0]);
    find('markdownPreview').click();
    await copied();
    await copied();
    expect(conversions()).toEqual([1, 1]);
  });

  it('takes its message away when something else is shown', async () => {
    mount();
    await copied();
    find('fullPreview').click();
    expect(status()).toBe('');
    // Also if the browser only answers after that
    await ready();
    const writing = Promise.withResolvers<void>();
    write.mockReturnValueOnce(writing.promise);
    find('copyPreview').click();
    find('markdownPreview').click();
    writing.resolve();
    await ready();
    expect(status()).toBe('');
  });

  it('copies nothing that only the preview has', async () => {
    // Not known to be normal, so it loads nothing from the web.
    Object.assign(browser.extension, { inIncognitoContext: false });
    mount();
    const { 'text/html': html } = await copied();
    expect(find<HTMLIFrameElement>('preview').srcdoc).toContain('Content-Security-Policy');
    expect(html).not.toMatch(/Content-Security-Policy|inert|<!--/);
  });

  it('copies the selection', async () => {
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, html: HTML, selectionHtml: '<i>Picked</i>' });
    mount();
    const parts = await copied();
    expect(parts['text/html']).toContain('<i>Picked</i>');
    expect(parts['text/html']).not.toContain('Heading');
    expect(parts['text/plain']).toBe('Seen: Picked');
  });

  it('leaves out user names and passwords', async () => {
    const own = 'https://annabelle:pa55@e.com/';
    const html = `<p><a href="next">Next</a> <a href="${own}b">B</a><img src="${own}c.png"></p>`;
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, url: `${own}a`, html });
    mount();
    const parts = await copied();
    find('markdownPreview').click();
    const all = JSON.stringify([parts, await copied()]);
    expect(all).toContain('[Next](https://e.com/next)');
    expect(all).toContain('https://e.com/c.png');
    expect(all).not.toMatch(/annabelle|pa55/);
  });

  it('waits until the page is read and shown', async () => {
    loads = false;
    const reading = Promise.withResolvers<CapturedPage>();
    vi.mocked(readPage).mockReturnValue(reading.promise);
    mount();
    expect(find('copyPreview').disabled).toBe(true);
    reading.resolve(PAGE);
    await vi.waitFor(() => expect(find<HTMLIFrameElement>('preview').srcdoc).toContain('Text'));
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(find('copyPreview').disabled).toBe(true);
    load();
    await ready();
  });

  it.each([
    ['is empty', () => vi.mocked(readPage).mockResolvedValue({ ...PAGE, html: '<p> </p>' }), 'noContentExtracted'],
    ['cannot be read', () => vi.mocked(readPage).mockRejectedValue(new ClipError('restrictedPage')), 'errorRestrictedPage'],
  ])('cannot be pressed if the page %s', async (_what, prepare, reason) => {
    prepare();
    mount();
    await vi.waitFor(() => expect(message()).toBe(reason));
    expect(find('copyPreview').disabled).toBe(true);
  });

  it('says so if the browser refuses, and again if it works after that', async () => {
    mount();
    await ready();
    const problem = new Error('Not allowed');
    write.mockRejectedValueOnce(problem);
    find('copyPreview').click();
    await vi.waitFor(() => expect(status()).toBe('errorCopyFailed'));
    expect(find('status').classList.contains('is-error')).toBe(true);
    expect(console.warn).toHaveBeenCalledWith(expect.any(String), problem);
    await copied();
    expect(find('status').classList.contains('is-error')).toBe(false);
  });

  it('says so if the browser does not know how to copy', async () => {
    mount();
    await ready();
    vi.stubGlobal('ClipboardItem', undefined);
    find('copyPreview').click();
    await vi.waitFor(() => expect(status()).toBe('errorCopyFailed'));
  });

  it('empties the status first, so that the same message is read out again', async () => {
    mount();
    await copied();
    find('copyPreview').click();
    expect(status()).toBe('');
    await vi.waitFor(() => expect(status()).toBe('copiedLabel'));
  });

  it('does nothing while a save runs, and tells nobody', async () => {
    mount();
    await copied();
    const saving = Promise.withResolvers<JobResult>();
    vi.mocked(browser.runtime.sendMessage).mockReturnValueOnce(saving.promise as never);
    find('saveAsBookmark').click();
    expect(status()).toBe('savingLabel');
    // Not `disabled`, which would take the focus away.
    expect(find('copyPreview').disabled).toBe(false);
    expect(find('copyPreview').ariaDisabled).toBe('true');
    write.mockClear();
    find('copyPreview').click();
    expect(write).not.toHaveBeenCalled();
    saving.resolve(result);
    await vi.waitFor(() => expect(status()).toBe('savedLabel a.html'));
    sent = [];
    await copied();
    expect(sent).toEqual([]);
  });

  it('leaves the message of a save alone that began while it was copying', async () => {
    mount();
    await ready();
    const writing = Promise.withResolvers<void>();
    write.mockReturnValueOnce(writing.promise);
    find('copyPreview').click();
    find('saveAsBookmark').click();
    await vi.waitFor(() => expect(status()).toBe('savedLabel a.html'));
    writing.resolve();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(status()).toBe('savedLabel a.html');
  });
});

describe('site access', () => {
  const allow = (contained: boolean, granted = true) => {
    vi.spyOn(browser.permissions, 'contains').mockImplementation((async () => contained) as never);
    return vi
      .spyOn(browser.permissions, 'request')
      .mockImplementation((async () => granted) as never);
  };

  it.each([
    ['chrome', ['http://*/*', 'https://*/*']],
    ['firefox', ['<all_urls>']],
  ])('can be allowed if the page cannot be read without it (%s)', async (name, origins) => {
    vi.stubEnv('BROWSER', name);
    const request = allow(true);
    vi.mocked(readPage).mockRejectedValueOnce(new ClipError('noAccess'));
    mount();
    await vi.waitFor(() => expect(message()).toBe('errorNoAccess'));
    expect(find('saveWholePageAsHtml').disabled).toBe(true);
    // Never without being asked
    expect(request).not.toHaveBeenCalled();
    find('grantAccess').click();
    expect(request).toHaveBeenCalledWith({ origins });
    await vi.waitFor(() => expect(find<HTMLInputElement>('title').value).toBe('Page title'));
    expect(message()).toBe('');
    expect(find('grantAccess').hidden).toBe(true);
    expect(find('saveWholePageAsHtml').disabled).toBe(false);
  });

  it('is asked for above the preview if Firefox reads the page without it', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    allow(false);
    mount();
    // Only the images are missing then.
    await vi.waitFor(() => expect(message()).toBe('noticeImagesNoAccess'));
    expect(find('grantAccess').hidden).toBe(false);
    expect(find('preview').hidden).toBe(false);
    expect(find('saveWholePageAsHtml').disabled).toBe(false);
  });

  // With "On click", the click on the button gives access to the site of the page alone.
  it.each([
    ['from elsewhere', '<img src="b.png"><img src="https://cdn.e.com/a.png">', 'noticeImagesNoAccess'],
    ['from elsewhere on a large screen', '<img src="b.png" srcset="//cdn.e.com/a.png 2x">', 'noticeImagesNoAccess'],
    ['of its own', '<img src="b.png"><img src="https://e.com:8080/a.png"><img src="data:image/png,"><img>', ''],
    ['', '<p>Text</p>', ''],
  ])('is asked for in Chrome only if the page has images %s', async (_which, html, notice) => {
    vi.stubEnv('BROWSER', 'chrome');
    const asked = allow(false);
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, html });
    mount();
    await vi.waitFor(() => expect(find('saveWholePageAsHtml').disabled).toBe(false));
    await vi.waitFor(() => expect(find('fullPreview').disabled).toBe(false));
    expect(message()).toBe(notice);
    expect(find('grantAccess').hidden).toBe(!notice);
    if (!notice) return;
    // Agreeing takes it away.
    allow(true);
    expect(asked).not.toHaveBeenCalled();
    find('grantAccess').click();
    await vi.waitFor(() => expect(message()).toBe(''));
  });

  it('does not hide that the page itself is empty', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    allow(false);
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, html: '<p> </p>' });
    mount();
    await vi.waitFor(() => expect(message()).toBe('noContentExtracted'));
    expect(find('grantAccess').hidden).toBe(false);
  });

  it('says so again if the browser refuses to ask', async () => {
    allow(false).mockRejectedValue(new Error('Not allowed here'));
    vi.mocked(readPage).mockRejectedValue(new ClipError('noAccess'));
    mount();
    await vi.waitFor(() => expect(message()).toBe('errorNoAccess'));
    const shown = vi.fn();
    new MutationObserver(shown).observe(find('previewMessage'), { childList: true });
    find('grantAccess').click();
    await vi.waitFor(() => expect(shown).toHaveBeenCalled());
    expect(message()).toBe('errorNoAccess');
    expect(find('grantAccess').hidden).toBe(false);
  });

  it('is no button for local files, which need a switch elsewhere', async () => {
    vi.mocked(readPage).mockRejectedValue(new ClipError('fileAccess'));
    mount();
    await vi.waitFor(() => expect(message()).toBe('errorFileAccess'));
    expect(find('grantAccess').hidden).toBe(true);
  });
});

describe('reading', () => {
  it('starts again if the tab goes on meanwhile, but not for ever', async () => {
    vi.mocked(readPage).mockRejectedValueOnce(new ClipError('tabChanged'));
    mount();
    await vi.waitFor(() => expect(find<HTMLInputElement>('title').value).toBe('Page title'));
    expect(readPage).toHaveBeenCalledTimes(2);

    vi.mocked(readPage).mockReset().mockRejectedValue(new ClipError('tabChanged'));
    mount();
    await vi.waitFor(() => expect(message()).toBe('errorTabChanged'));
    expect(readPage).toHaveBeenCalledTimes(3);
  });

  describe('while the tab changes its address', () => {
    const NEXT = 'https://e.com/next';
    const change = (url: string | undefined, { tabId = 7, title = 'Next title' } = {}) =>
      fakeBrowser.tabs.onUpdated.trigger(tabId, { url } as never, { id: tabId, url, title } as never);
    const pressed = () => {
      sent = [];
      find('saveWholePageAsHtml').click();
      return (sent[0] as unknown as { request: ClipRequest }).request.url;
    };

    it('follows it, so that a press is about the page that is there now', async () => {
      vi.mocked(readPage).mockReturnValue(new Promise(() => {}));
      mount();
      await vi.waitFor(() => expect(readPage).toHaveBeenCalled());
      await change(NEXT, { tabId: 8 });
      await change(undefined);
      expect(find<HTMLInputElement>('title').value).toBe('Tab title');
      await change(NEXT);
      expect(find<HTMLInputElement>('title').value).toBe('Next title');
      expect(pressed()).toBe(NEXT);
      // The browser reads the page once it is there. No need to ask again.
      expect(readPage).toHaveBeenCalledTimes(1);
    });

    it('does not once it has read the page', async () => {
      mount();
      await vi.waitFor(() => expect(find<HTMLInputElement>('title').value).toBe('Page title'));
      await change(NEXT);
      expect(find<HTMLInputElement>('title').value).toBe('Page title');
      expect(pressed()).toBe(PAGE.url);
    });

    it('does not once it knows that the page cannot be read', async () => {
      vi.mocked(readPage).mockRejectedValueOnce(new ClipError('restrictedPage'));
      mount();
      await vi.waitFor(() => expect(message()).toBe('errorRestrictedPage'));
      await change(NEXT);
      expect(message()).toBe('errorRestrictedPage');
      sent = [];
      find('saveAsBookmark').click();
      expect(sent).toMatchObject([{ request: { url: PAGE.url } }]);
    });

    it('does nothing with a page it was given', async () => {
      const found = { readable: false, title: 'Given', tags: [] };
      mount(withPage(start(), PAGE, found, { enableAutoTagging: false }));
      await change(NEXT);
      expect(find<HTMLInputElement>('title').value).toBe('Given');
      expect(readPage).not.toHaveBeenCalled();
    });
  });

  /** What the user does in a field while the page is read, and what is there after it. */
  async function during(id: 'title' | 'tags', act: (input: HTMLInputElement) => void) {
    const reading = Promise.withResolvers<CapturedPage>();
    vi.mocked(readPage).mockReturnValue(reading.promise);
    await browser.storage.sync.set({ enableAutoTagging: true });
    mount();
    await vi.waitFor(() => expect(readPage).toHaveBeenCalled());
    const input = find<HTMLInputElement>(id);
    input.focus();
    act(input);
    input.dispatchEvent(new Event('input'));
    reading.resolve({ ...PAGE, html: '<meta name="keywords" content="web"><p>Text</p>' });
    await vi.waitFor(() => expect(find('fullPreview').disabled).toBe(false));
    // With | at both ends of what is selected, or once for a cursor
    const { value, selectionStart, selectionEnd } = input;
    const parts = [value.slice(0, selectionStart!), value.slice(selectionEnd!)];
    const picked = value.slice(selectionStart!, selectionEnd!);
    return parts.join(picked ? `|${picked}|` : '|');
  }

  it.each([
    ['foo|', 'foo|, web'],
    ['foo, |', 'foo, |, web'],
    ['foo,|', 'foo,|, web'],
    ['f|oo, b', 'f|oo, b, web'],
    // There is nothing to go on from, so it goes on behind them.
    ['|', 'web, |'],
  ])('leaves tags alone that the user types meanwhile, and the cursor (%s)', async (typed, after) => {
    const shown = await during('tags', (input) => {
      input.value = typed.replace('|', '');
      input.setSelectionRange(typed.indexOf('|'), typed.indexOf('|'));
    });
    expect(shown).toBe(after);
  });

  it.each([
    ['all of it', 0, 9, '|Page title|'],
    ['the end', 9, 9, 'Page title|'],
    ['the start', 0, 0, '|Page title'],
    // Being changed. Another title would not fit to that.
    ['a place in it', 3, 3, 'Tab| title'],
    ['a part of it', 0, 3, '|Tab| title'],
  ])('leaves %s selected in the title', async (_what, from, to, after) => {
    expect(await during('title', (input) => input.setSelectionRange(from, to))).toBe(after);
  });

  it('waits for a word that is still being composed, as in Japanese', async () => {
    const reading = Promise.withResolvers<CapturedPage>();
    vi.mocked(readPage).mockReturnValue(reading.promise);
    mount();
    const title = find<HTMLInputElement>('title');
    title.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    reading.resolve(PAGE);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(title.value).toBe('Tab title');
    title.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    await vi.waitFor(() => expect(title.value).toBe('Page title'));
  });

  it('has a place for the reason from the start, so that it is read out', async () => {
    vi.mocked(readPage).mockRejectedValue(new ClipError('restrictedPage'));
    mount();
    const status = find('previewMessage');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe('');
    expect(status.closest('[hidden]')).toBeNull();
    await vi.waitFor(() => expect(status.textContent).toBe('errorRestrictedPage'));
  });

  it('does not replace a page the clipper was given', async () => {
    const found = { readable: false, title: 'Given', tags: [] };
    result = { ok: false, error: 'tabChanged' };
    mount(withPage(start(), PAGE, found, { enableAutoTagging: false }));
    find('saveAsMhtml').click();
    await vi.waitFor(() => expect(find('status').textContent).toBe('errorTabChanged'));
    expect(readPage).not.toHaveBeenCalled();
    expect(find<HTMLInputElement>('title').value).toBe('Given');
  });
});

describe('a popup that the menu has opened', () => {
  const CLICKED: ClipRequest = {
    action: 'html',
    source: { tabId: 7, windowId: 3, frameId: 4 },
    url: PAGE.url,
  };
  const PICKED = { ...PAGE, title: 'Clicked', selectionHtml: '<p>Picked</p>' };
  let reading: PromiseWithResolvers<CapturedPage | undefined>;
  beforeEach(() => {
    reading = Promise.withResolvers();
    const { source, url = '' } = CLICKED;
    mountClipper(document.querySelector('main')!, initialState({ source, url, tabTitle: 'Tab title' }), {
      clicked: { request: CLICKED, page: reading.promise },
    });
  });
  const title = () => find<HTMLInputElement>('title').value;
  const lastRequest = () => (sent.findLast(({ type }) => type === 'run') as unknown as { request: ClipRequest }).request;
  const moveOn = () =>
    vi.mocked(browser.tabs.get).mockImplementation((async () => ({ url: 'https://e.com/next', title: 'Next' })) as never);

  it('shows what was clicked, and reads nothing itself', async () => {
    expect(title()).toBe('Tab title');
    reading.resolve(PICKED);
    await vi.waitFor(() => expect(title()).toBe('Clicked'));
    expect(find('simplifiedPreview').textContent).toBe('modeSelection');
    expect(find('simplifiedPreview').ariaPressed).toBe('true');
    expect(readPage).not.toHaveBeenCalled();
    expect(readClicked).not.toHaveBeenCalled();
    find('saveWholePageAsHtml').click();
    await vi.waitFor(() => expect(sent.at(-1)).toMatchObject({ page: PICKED, request: { content: 'selection' } }));
  });

  it('saves it also before it is there', async () => {
    find('saveWholePageAsHtml').click();
    // The frame says that its selection was clicked.
    expect(lastRequest()).toEqual({ ...CLICKED, content: 'auto' });
  });

  it('shows it also if the tab went on meanwhile', async () => {
    moveOn();
    await fakeBrowser.tabs.onUpdated.trigger(7, { url: 'https://e.com/next' } as never, { id: 7, url: 'https://e.com/next', title: 'Next' } as never);
    reading.resolve(PICKED);
    await vi.waitFor(() => expect(title()).toBe('Clicked'));
    find('saveAsBookmark').click();
    expect(lastRequest().url).toBe(PAGE.url);
  });

  it('reads it itself if the background could not, and says why not', async () => {
    vi.mocked(readClicked).mockRejectedValueOnce(new ClipError('noAccess'));
    vi.spyOn(browser.permissions, 'request').mockImplementation((async () => true) as never);
    reading.resolve(undefined);
    await vi.waitFor(() => expect(message()).toBe('errorNoAccess'));
    vi.mocked(readClicked).mockResolvedValue(PICKED);
    find('grantAccess').click();
    await vi.waitFor(() => expect(title()).toBe('Clicked'));
    expect(vi.mocked(readClicked).mock.calls).toEqual(Array(2).fill([CLICKED.source, PAGE.url]));
    expect(readPage).not.toHaveBeenCalled();
  });

  it('shows the next page like any other popup if the tab went on before it was read', async () => {
    moveOn();
    vi.mocked(readClicked).mockRejectedValue(new ClipError('tabChanged'));
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, title: 'Next', url: 'https://e.com/next' });
    find<HTMLInputElement>('tags').value = 'mine';
    find('tags').dispatchEvent(new Event('input'));
    reading.resolve(undefined);
    await vi.waitFor(() => expect(find('fullPreview').disabled).toBe(false));
    expect(title()).toBe('Next');
    expect(find<HTMLInputElement>('tags').value).toBe('mine');
    // Not the frame that was clicked in the page before
    expect(vi.mocked(readPage).mock.calls).toEqual([[{ tabId: 7, windowId: 3 }, { selection: true }]]);
  });

  it('goes along with the tab after that, and keeps what the user typed', async () => {
    reading.resolve(PICKED);
    await vi.waitFor(() => expect(title()).toBe('Clicked'));
    find<HTMLInputElement>('title').value = 'Mine';
    find('title').dispatchEvent(new Event('input'));
    moveOn();
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, title: 'Next', url: 'https://e.com/next' });
    result = { ok: false, error: 'tabChanged' };
    find('saveScreenshot').click();
    await vi.waitFor(() => expect(readPage).toHaveBeenCalledTimes(1));
    expect(vi.mocked(readPage).mock.calls[0]![0].frameId).toBeUndefined();
    await vi.waitFor(() => expect(find('simplifiedPreview').textContent).toBe('modeSimplified'));
    result = { ok: true, fileName: 'a.html' };
    find('saveAsBookmark').click();
    expect(lastRequest()).toMatchObject({ url: 'https://e.com/next', title: 'Mine' });
    await vi.waitFor(() => expect(find('status').textContent).toContain('a.html'));
  });
});

describe('the focus', () => {
  const focused = () => document.activeElement!.id;

  it.each([
    ['saveWholePageAsHtml', 'saveScreenshot'],
    ['saveFullScreenshot', 'saveAsBookmark'],
    ['saveAsBookmark', 'saveAsBookmark'],
  ])('stays near a button that cannot be pressed again (%s)', async (pressed, next) => {
    mount();
    await vi.waitFor(() => expect(find('fullPreview').disabled).toBe(false));
    result = { ok: false, error: 'tabChanged' };
    vi.mocked(readPage).mockRejectedValue(new ClipError('restrictedPage'));
    find(pressed).focus();
    find(pressed).click();
    await vi.waitFor(() => expect(message()).toBe('errorRestrictedPage'));
    expect(focused()).toBe(next);
  });

  it('goes on to the title once access is allowed, as that button is gone then', async () => {
    vi.mocked(readPage).mockRejectedValueOnce(new ClipError('noAccess'));
    vi.spyOn(browser.permissions, 'request').mockImplementation((async () => true) as never);
    mount();
    await vi.waitFor(() => expect(find('grantAccess').hidden).toBe(false));
    find('grantAccess').focus();
    find('grantAccess').click();
    await vi.waitFor(() => expect(find('grantAccess').hidden).toBe(true));
    expect(focused()).toBe('title');
  });
});

it('a held Enter presses a button only once', async () => {
  mount();
  await vi.waitFor(() => expect(find('fullPreview').disabled).toBe(false));
  /** Whether the browser presses the button, or does what else the key is for. */
  const isPassedOn = (id: string, more: KeyboardEventInit) =>
    find(id).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...more }));
  expect(isPassedOn('saveAsBookmark', {})).toBe(true);
  expect(isPassedOn('saveAsBookmark', { repeat: true })).toBe(false);
  expect(isPassedOn('saveAsBookmark', { key: 'Tab', repeat: true })).toBe(true);
  expect(isPassedOn('title', { repeat: true })).toBe(true);
});

describe('the button for the settings', () => {
  const open = (work: () => Promise<void>) =>
    vi.spyOn(browser.runtime, 'openOptionsPage').mockImplementation(work as never);

  it('tells when they are open', async () => {
    const opening = Promise.withResolvers<void>();
    open(() => opening.promise);
    const opened = vi.fn();
    mountClipper(document.querySelector('main')!, start(), { onSettingsOpened: opened });
    find('openSettings').click();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // The popup would close too early.
    expect(opened).not.toHaveBeenCalled();
    opening.resolve();
    await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
  });

  it('does not if they could not be opened', async () => {
    open(async () => {
      throw new Error('No window');
    });
    const opened = vi.fn();
    mountClipper(document.querySelector('main')!, start(), { onSettingsOpened: opened });
    find('openSettings').click();
    await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
    expect(opened).not.toHaveBeenCalled();
  });
});

describe('a press', () => {
  it('sends the page with the request, before anything else can happen', async () => {
    mount();
    await vi.waitFor(() => expect(find<HTMLInputElement>('title').value).toBe('Page title'));
    sent = [];
    find('saveAsBookmark').click();
    // The popup may be gone after this.
    expect(sent).toMatchObject([
      { type: 'run', page: { ...PAGE, html: '' }, request: { action: 'bookmark', title: 'Page title', tags: [] } },
    ]);
    await vi.waitFor(() => expect(find('status').textContent).toBe('savedLabel a.html'));
  });

  it.each([
    // Chrome refuses a message of more than 64 MiB.
    ['chrome', 8_000_000, true],
    ['chrome', 8_000_001, false],
    ['firefox', 8_000_001, true],
    ['firefox', 100_000_000, true],
    ['firefox', 100_000_001, false],
  ])('in %s takes a page of %i characters along: %s', async (name, length, along) => {
    vi.stubEnv('BROWSER', name);
    const rest = PAGE.html.length + PAGE.url.length + PAGE.title.length;
    const page = { ...PAGE, screenshot: 'x'.repeat(length - rest) };
    mount(withPage(start(), page, { readable: false, title: 'T', tags: [] }, { enableAutoTagging: false }));
    sent = [];
    find('saveWholePageAsHtml').click();
    // At once, as the popup can close. Else the page goes to the workspace first.
    expect(sent.map(({ type, page: sentPage }) => [type, sentPage === page])).toEqual(
      along ? [['run', true]] : [],
    );
    if (!along) await vi.waitFor(() => expect(sent[0]?.type).toBe('open-workspace'));
  });

  it('can be replaced while it waits for the page', async () => {
    vi.mocked(readPage).mockReturnValue(new Promise(() => {}));
    const first = Promise.withResolvers<JobResult>();
    mount();
    sent = [];
    vi.mocked(browser.runtime.sendMessage).mockImplementationOnce((async (each: (typeof sent)[0]) => {
      sent.push(each);
      return first.promise;
    }) as never);
    find('saveWholePageAsHtml').click();
    find('saveWholePageAsHtml').click();
    expect(sent).toHaveLength(1);
    expect(find('saveAsBookmark').ariaDisabled).toBe('false');
    find('saveAsBookmark').click();
    expect(sent).toMatchObject([{ id: sent[0]!.id }, { type: 'run', replaces: sent[0]!.id }]);
    await vi.waitFor(() => expect(find('status').textContent).toBe('savedLabel a.html'));
    // Its answer is of no interest any more.
    first.resolve({ ok: false, error: 'saveFailed' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(find('status').textContent).toBe('savedLabel a.html');
  });

  it('tells the background once its failure is shown here, so that the toolbar button need not', async () => {
    const clears = () => sent.filter(({ type }) => type === 'clear-error').length;
    mount();
    // Also when the popup is opened
    expect(clears()).toBe(1);
    result = { ok: false, error: 'saveFailed' };
    find('saveAsBookmark').click();
    await vi.waitFor(() => expect(find('status').textContent).toBe('errorSaveFailed'));
    expect(clears()).toBe(2);
    for (const other of [{ ok: false, error: 'cancelled' }, { ok: true, fileName: 'b.html' }] as const) {
      result = other;
      find('saveAsBookmark').click();
      await vi.waitFor(() => expect(find('saveAsBookmark').ariaDisabled).toBe('false'));
    }
    expect(clears()).toBe(2);
  });

  it('that fails says what the browser said about it, as text', async () => {
    mount();
    result = { ok: false, error: 'saveFailed', detail: '<b>FILE_FAILED</b>' };
    find('saveAsBookmark').click();
    const reason = 'errorSaveFailed (<b>FILE_FAILED</b>)';
    await vi.waitFor(() => expect(find('status').textContent).toBe(reason));
  });

  it('that does not reach the background says why', async () => {
    mount();
    const problem = new Error('Could not establish connection.');
    vi.mocked(browser.runtime.sendMessage).mockRejectedValueOnce(problem);
    find('saveAsBookmark').click();
    const reason = 'errorSaveFailed (Could not establish connection.)';
    await vi.waitFor(() => expect(find('status').textContent).toBe(reason));
    const line = 'The background did not answer: Error: Could not establish connection.';
    expect(console.warn).toHaveBeenCalledWith(line, problem);
  });

  /** With a page too large for one message. `answer` is for all that is sent after the press. */
  async function pressWithLargePage(answer: () => Promise<unknown>): Promise<void> {
    // Not large in its text, which would take seconds to convert for the preview.
    vi.mocked(readPage).mockResolvedValue({ ...PAGE, screenshot: 'x'.repeat(8_000_001) });
    mount();
    await vi.waitFor(() => expect(find('fullPreview').disabled).toBe(false));
    const send = vi.mocked(browser.runtime.sendMessage).mockClear().mockImplementation(answer as never);
    vi.useFakeTimers();
    try {
      find('saveWholePageAsHtml').click();
      // It tries several times, with pauses.
      await vi.advanceTimersByTimeAsync(5000);
    } finally {
      vi.useRealTimers();
    }
    const types = send.mock.calls.map(([message]) => (message as unknown as { type: string }).type);
    expect(types).toContain('open-workspace');
    expect(types).not.toContain('run');
  }

  it('that does not get a large page to the background says why', async () => {
    await pressWithLargePage(() => Promise.reject(new Error('Could not establish connection.')));
    expect(find('status').textContent).toBe('errorSaveFailed (Could not establish connection.)');
  });

  it.each([
    ['does not answer', undefined],
    ['fails', { text: JSON.stringify({ error: { message: 'The workspace holds nothing with the ID 1' } }) }],
  ])('has none of our own words in its reason if the workspace %s', async (_what, answer) => {
    await pressWithLargePage(async () => answer);
    expect(find('status').textContent).toBe('errorSaveFailed');
  });

  it('that nobody answers is an error, and the next one works', async () => {
    mount();
    vi.mocked(browser.runtime.sendMessage).mockResolvedValueOnce(undefined as never);
    find('saveAsBookmark').click();
    // The browser has said nothing about it.
    await vi.waitFor(() => expect(find('status').textContent).toBe('errorSaveFailed'));
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('No answer'), expect.any(Error));
    find('saveAsBookmark').click();
    await vi.waitFor(() => expect(find('status').textContent).toBe('savedLabel a.html'));
  });
});

describe('in a window', () => {
  const SOURCE = { tabId: 7, windowId: 3 };
  const OFF = { enableAutoTagging: false };
  const FILE = { parts: ['QUI='], mime: 'image/png', extension: 'png' };
  const SHOT: Partial<ClipRequest> = { action: 'screenshot', title: 'Shot', tags: [] };
  const done = vi.fn();
  let listened: { mock: { calls: Parameters<typeof document.addEventListener>[] } };
  beforeEach(() => {
    done.mockReset();
    listened = vi.spyOn(document, 'addEventListener') as typeof listened;
  });
  // The document stays for the next test, unlike what is in it.
  afterEach(() => {
    for (const [type, listener] of listened.mock.calls) document.removeEventListener(type, listener);
  });

  function open(
    mode: PendingClip['mode'],
    request: Partial<ClipRequest> = {},
    content: Parameters<typeof openedState>[1] = { page: PAGE },
  ) {
    const pending = { mode, source: SOURCE, request: { action: 'html', source: SOURCE, ...request } } as const;
    mountClipper(document.querySelector('main')!, openedState(pending, content, OFF), { onDone: done });
    sent = [];
  }
  const type = (id: string, value: string) => {
    const input = find<HTMLInputElement>(id);
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const press = (key: string, more: KeyboardEventInit = {}, target: Element = find('title')) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...more });
    target.dispatchEvent(event);
  };
  const runs = () => sent.filter((each) => each.type === 'run') as unknown as { request: ClipRequest }[];
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  describe('for editing', () => {
    it('stays open after saving, and shows what was saved', async () => {
      open('edit');
      type('title', 'Mine');
      press('Enter');
      press('Escape');
      expect(sent).toEqual([]);
      find('saveWholePageAsHtml').click();
      await vi.waitFor(() => expect(find('status').textContent).toBe('savedLabel a.html'));
      expect(runs()).toMatchObject([{ page: PAGE, request: { title: 'Mine' } }]);
      expect(done).not.toHaveBeenCalled();
      expect(find('saveConfirmed').closest('[hidden]')).not.toBeNull();
      expect(find('copyPreview').closest('[hidden]')).toBeNull();
    });

    it('keeps its page and what was typed if the tab went on', async () => {
      open('edit');
      type('title', 'Mine');
      type('tags', 'one1, two');
      await fakeBrowser.tabs.onUpdated.trigger(7, { url: 'https://e.com/b' } as never, { id: 7 } as never);
      result = { ok: false, error: 'tabChanged' };
      find('saveScreenshot').click();
      await vi.waitFor(() => expect(find('status').textContent).toBe('errorTabWentOn'));
      await settled();
      expect(readPage).not.toHaveBeenCalled();
      expect(readClicked).not.toHaveBeenCalled();
      result = { ok: true, fileName: 'a.html' };
      find('saveWholePageAsHtml').click();
      expect(runs().at(-1)).toMatchObject({ page: PAGE, request: { title: 'Mine', tags: ['one1', 'two'] } });
    });

    it.each(['before it opened', 'later'])('offers less once the tab is closed (%s)', async (when) => {
      if (when !== 'later') vi.mocked(browser.tabs.get).mockRejectedValue(new Error('No tab'));
      open('edit');
      await settled();
      if (when === 'later') {
        await fakeBrowser.tabs.onRemoved.trigger(8, {} as never);
        expect(find('saveScreenshot').disabled).toBe(false);
        await fakeBrowser.tabs.onRemoved.trigger(7, {} as never);
      }
      const isOff = (id: string) => find(id).disabled;
      expect(['saveScreenshot', 'saveFullScreenshot', 'saveAsMhtml'].map(isOff)).toEqual([true, true, true]);
      expect(['saveWholePageAsHtml', 'saveAsBookmark'].map(isOff)).toEqual([false, false]);
      expect(find<HTMLInputElement>('title').value).toBe('Page title');
    });

    it('reads the page itself if that was not possible before', async () => {
      open('edit', { url: PAGE.url }, {});
      await vi.waitFor(() => expect(find<HTMLInputElement>('title').value).toBe('Page title'));
      expect(readClicked).toHaveBeenCalledWith(SOURCE, PAGE.url);
      expect(readPage).not.toHaveBeenCalled();
    });

    it.each([
      ['before it is read', 0],
      ['while it is read', 1],
    ])('never takes another page for it (%s)', async (_when, reads) => {
      vi.mocked(readClicked).mockRejectedValue(new ClipError('tabChanged'));
      const next = { url: 'https://e.com/b', title: 'Next' };
      if (!reads) vi.mocked(browser.tabs.get).mockResolvedValue(next as never);
      open('edit', { url: PAGE.url }, {});
      await fakeBrowser.tabs.onUpdated.trigger(7, { url: next.url } as never, { id: 7, ...next } as never);
      await vi.waitFor(() => expect(message()).toBe('errorTabChanged'));
      expect(readClicked).toHaveBeenCalledTimes(reads);
      expect(find<HTMLInputElement>('title').value).not.toBe('Next');
      result = { ok: false, error: 'tabChanged' };
      find('saveAsBookmark').click();
      expect(runs()).toMatchObject([{ request: { url: PAGE.url } }]);
      await vi.waitFor(() => expect(find('status').textContent).toBe('errorTabChanged'));
      await settled();
      expect(readClicked).toHaveBeenCalledTimes(reads);
      expect(browser.tabs.get).toHaveBeenCalledTimes(2);
    });
  });

  it('says that images will be missing, until access is allowed', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    const contains = vi.spyOn(browser.permissions, 'contains');
    contains.mockImplementation((async () => false) as never);
    vi.spyOn(browser.permissions, 'request').mockImplementation((async () => true) as never);
    open('edit');
    await vi.waitFor(() => expect(message()).toBe('noticeImagesNoAccess'));
    contains.mockImplementation((async () => true) as never);
    find('grantAccess').click();
    await vi.waitFor(() => expect(message()).toBe(''));
    expect(readClicked).not.toHaveBeenCalled();
    // Nothing is loaded for these.
    contains.mockImplementation((async () => false) as never);
    open('confirm', { action: 'bookmark' });
    await settled();
    expect(message()).toBe('');
  });

  describe('that asks first', () => {
    const ask = (request: Partial<ClipRequest> = {}, content?: Parameters<typeof openedState>[1]) =>
      open('confirm', { content: 'simplified', ...request }, content);

    it('has nothing to choose but title and tags', () => {
      ask();
      for (const id of ['contentModeSwitch', 'copyPreview', 'openSettings', 'savingActionsArea', 'actionsLabel'])
        expect(find(id).closest('[hidden]'), id).not.toBeNull();
      expect(document.querySelector('.footer')!.closest('[hidden]')).not.toBeNull();
      expect(find('saveConfirmed').closest('[hidden]')).toBeNull();
      expect(document.activeElement).toBe(find('title'));
    });

    it.each([
      ['Save', () => find('saveConfirmed').click()],
      ['Enter', () => press('Enter')],
    ])('saves what it shows with %s, once, and closes after that', async (_how, act) => {
      const saving = Promise.withResolvers<JobResult>();
      ask();
      vi.mocked(browser.runtime.sendMessage).mockImplementation((async (each: (typeof sent)[0]) => {
        sent.push(each);
        return saving.promise;
      }) as never);
      type('title', 'Mine');
      type('tags', 'one1');
      act();
      act();
      press('Escape');
      find('cancelSaving').click();
      await settled();
      expect(runs()).toMatchObject([
        { page: PAGE, request: { action: 'html', content: 'simplified', title: 'Mine', tags: ['one1'] } },
      ]);
      expect(done).not.toHaveBeenCalled();
      saving.resolve({ ok: true, fileName: 'a.html' });
      await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1));
    });

    it.each([
      ['Cancel', () => find('cancelSaving').click()],
      ['Escape', () => press('Escape')],
    ])('closes with %s, and saves nothing', async (_how, act) => {
      ask();
      act();
      expect(done).toHaveBeenCalledTimes(1);
      expect(sent).toEqual([]);
    });

    it('leaves Enter and Escape to a word that is composed, and Enter to a button', () => {
      ask();
      for (const key of ['Enter', 'Escape']) press(key, { isComposing: true });
      press('Enter', { repeat: true });
      press('Enter', {}, find('cancelSaving'));
      expect(sent).toEqual([]);
      expect(done).not.toHaveBeenCalled();
    });

    it.each([
      ['the page', { action: 'html' }, { page: PAGE }],
      ['a file', SHOT, { file: FILE }],
    ] as const)('stays open if saving fails, and still has all it needs (%s)', async (_what, request, content) => {
      ask(request as Partial<ClipRequest>, content);
      type('title', 'Mine');
      for (const error of ['saveFailed', 'cancelled'] as const) {
        result = { ok: false, error };
        find('saveConfirmed').click();
        await vi.waitFor(() => expect(find('saveConfirmed').ariaDisabled).toBe('false'));
        expect(find('status').textContent).toBe(error === 'cancelled' ? '' : 'errorSaveFailed');
      }
      expect(done).not.toHaveBeenCalled();
      result = { ok: true, fileName: 'a' };
      find('saveConfirmed').click();
      await vi.waitFor(() => expect(done).toHaveBeenCalled());
      expect(runs()).toHaveLength(3);
      for (const run of runs()) expect(run).toMatchObject({ request: { title: 'Mine' }, ...content });
    });

    it('sends a file along at once, as the window can be closed at any moment', () => {
      ask(SHOT, { file: FILE });
      find('saveConfirmed').click();
      expect(sent).toMatchObject([{ type: 'run', request: { action: 'screenshot' }, file: FILE }]);
      expect(isHeld()).toBe(false);
    });

    /** Whether the browser asks before it closes the window. */
    const isHeld = () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

    it.each<['file' | 'page', Partial<ClipRequest>, Content]>([
      ['file', SHOT, { file: { ...FILE, parts: ['A'.repeat(6_000_000), 'B'.repeat(6_000_000)] } }],
      ['page', { action: 'bookmark' }, { page: { ...PAGE, screenshot: 'x'.repeat(8_000_001) } }],
    ])('stays open until a large %s is in the workspace', async (kind, request, content) => {
      ask(request, content);
      const [putting, saving] = [Promise.withResolvers<void>(), Promise.withResolvers<JobResult>()];
      const puts: { method: string; args: unknown[] }[] = [];
      let text = '';
      vi.mocked(browser.runtime.sendMessage).mockImplementation((async (each: Record<string, unknown>) => {
        if (each.target === 'background') {
          sent.push(each as never);
          return each.type === 'run' ? saving.promise : undefined;
        }
        text += each.text as string;
        if (each.piece !== (each.pieces as number) - 1) return {};
        const call = JSON.parse(text);
        text = '';
        await putting.promise;
        puts.push(call);
        const id = `id${puts.length}`;
        return { text: JSON.stringify({ value: call.method === 'putPage' ? id : { id } }) };
      }) as never);
      expect(isHeld()).toBe(false);
      find('saveConfirmed').click();
      await settled();
      expect(runs()).toEqual([]);
      expect(isHeld()).toBe(true);
      putting.resolve();
      await vi.waitFor(() => expect(runs()).toHaveLength(1));
      await settled();
      expect(isHeld()).toBe(false);
      expect(runs()).toMatchObject([{ request: { captured: { kind, id: `id${puts.length}` } } }]);
      if (kind === 'file')
        expect(puts.map(({ method, args }) => [method, args[1] ?? args[0]])).toEqual([
          ...content.file!.parts.map((base64) => ['putFile', { base64, mime: '', extension: 'png', expires: true }]),
          // The background may never get to know of it.
          ['joinFiles', { mime: 'image/png', extension: 'png', expires: true }],
        ]);
      saving.resolve({ ok: true, fileName: 'a' });
      await vi.waitFor(() => expect(done).toHaveBeenCalled());
    });

    it('shows a picture as it will be, and says so if it cannot', async () => {
      ask({ action: 'image', title: 'A', tags: [] }, { file: FILE });
      const image = document.querySelector<HTMLImageElement>('#previewBox img')!;
      expect(image.src).toBe('data:image/png;base64,QUI=');
      expect(image.closest('[hidden]')).toBeNull();
      expect(find('previewBox').ariaBusy).toBe('false');
      expect(find('preview').hidden).toBe(true);
      image.dispatchEvent(new Event('error'));
      expect(message()).toBe('noImagePreview');
      expect(image.closest('[hidden]')).not.toBeNull();
      type('title', 'B');
      expect(message()).toBe('noImagePreview');
    });

    it.each([
      ['image/png', 'blob:test'],
      // Opened on its own, that would be a page of the extension.
      ['image/svg+xml', 'data:image/svg+xml;base64,QUJDREVG'],
    ])('shows a very large picture without a text of all of it (%s)', async (mime, address) => {
      const blobs: Blob[] = [];
      URL.createObjectURL = (blob) => `blob:test${blobs.push(blob as Blob) > 1 ? 'twice' : ''}`;
      ask({ action: 'image', title: 'A', tags: [] }, { file: { ...FILE, mime, parts: ['QUJD', 'REVG'] } });
      const image = document.querySelector<HTMLImageElement>('#previewBox img')!;
      expect(image.src).toBe(address);
      if (address === 'blob:test') expect([await blobs[0]!.text(), blobs[0]!.type]).toEqual(['ABCDEF', mime]);
    });

    it('shows the address of a bookmark as it is saved, without a user name and password', () => {
      const url = 'http://anna:pa55wort@e.com/@anna';
      ask({ action: 'linkBookmark' }, { page: { url, title: url, html: '' } });
      expect(find('previewAddress').textContent).toBe('http://e.com/@anna');
      expect(find<HTMLInputElement>('title').value).toBe('http://e.com/@anna');
    });

    it('shows the address of a bookmark, as text', () => {
      const url = 'https://e.com/?<b>x</b>';
      ask({ action: 'linkBookmark' }, { page: { url, title: 'Link', html: '' } });
      expect(find('previewAddress').textContent).toBe(url);
      expect(find('previewAddress').closest('[hidden]')).toBeNull();
      expect(find('previewBox').ariaBusy).toBe('false');
      expect(message()).toBe('');
      expect(find('preview').hidden).toBe(true);
    });
  });

  it('can have nothing but a text', () => {
    mountMessage(document.querySelector('main')!, 'Some reason', done);
    const text = document.querySelector('[role="alert"]')!;
    expect(text.textContent).toBe('Some reason');
    expect(document.querySelector('input, button')).toBeNull();
    press('Escape', {}, document.body);
    expect(done).toHaveBeenCalledTimes(1);
  });
});
