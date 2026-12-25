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
import { ClipError, type CapturedPage, type JobResult } from '../src/shared/types';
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
let sent: { type: string; page?: CapturedPage }[];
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
    await vi.waitFor(() => expect(message()).toBe('errorNoAccess'));
    expect(find('grantAccess').hidden).toBe(false);
    expect(find('preview').hidden).toBe(false);
    expect(find('saveWholePageAsHtml').disabled).toBe(false);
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

  it('leaves alone what the user types meanwhile, and the cursor', async () => {
    const reading = Promise.withResolvers<CapturedPage>();
    vi.mocked(readPage).mockReturnValue(reading.promise);
    await browser.storage.sync.set({ enableAutoTagging: true });
    mount();
    const tags = find<HTMLInputElement>('tags');
    tags.focus();
    tags.value = 'mine';
    tags.dispatchEvent(new Event('input'));
    reading.resolve({ ...PAGE, html: '<meta name="keywords" content="web"><p>Text</p>' });
    await vi.waitFor(() => expect(tags.value).toBe('mine, web'));
    expect(tags.selectionStart).toBe(4);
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

describe('a press', () => {
  it('sends the page with the request, before anything else can happen', async () => {
    mount();
    await vi.waitFor(() => expect(find<HTMLInputElement>('title').value).toBe('Page title'));
    sent = [];
    find('saveAsBookmark').click();
    // The popup may be gone after this.
    expect(sent).toMatchObject([
      { type: 'run', page: PAGE, request: { action: 'bookmark', title: 'Page title', tags: [] } },
    ]);
    await vi.waitFor(() => expect(find('status').textContent).toBe('savedLabel a.html'));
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
