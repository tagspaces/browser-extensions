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
import { readPage } from '../src/background/page-reader';
import { ClipError, type CapturedPage, type ClipRequest, type JobResult } from '../src/shared/types';
import { initialState, withPage } from '../src/ui/clipper-state';
import { mountClipper } from '../src/ui/clipper-view';

// Has tests of its own. The browser tests use the real one.
vi.mock('../src/background/page-reader', () => ({ readPage: vi.fn() }));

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
  vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
  vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({
    url: PAGE.url,
    title: 'Tab title',
  })) as never);
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementation((async (each: (typeof sent)[0]) => {
    sent.push(each);
    return each.type === 'run' ? result : undefined;
  }) as never);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const mount = (state = start()) => mountClipper(document.querySelector('main')!, state);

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

  it('that nobody answers is an error, and the next one works', async () => {
    mount();
    vi.mocked(browser.runtime.sendMessage).mockResolvedValueOnce(undefined as never);
    find('saveAsBookmark').click();
    await vi.waitFor(() => expect(find('status').textContent).toBe('errorSaveFailed'));
    find('saveAsBookmark').click();
    await vi.waitFor(() => expect(find('status').textContent).toBe('savedLabel a.html'));
  });
});
