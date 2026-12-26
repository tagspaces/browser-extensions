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
import en from '../_locales/en/messages.json';
import { applyMenu, menuItemsFor, toMenuRequest, type MenuClick } from '../src/background/menu';
import { MENU_ITEMS } from '../src/shared/menu-items';
import { saveSetting, withDefaults } from '../src/shared/settings';

const TAB = { id: 7, windowId: 3, url: 'https://e.com/a' };
const SOURCE = { tabId: 7, windowId: 3 };
const PAGE = ['page', 'frame', 'selection'];

describe('the items', () => {
  it('have their texts and places', () => {
    const texts = en as Record<string, { message: string }>;
    expect(MENU_ITEMS.map((item) => [item.id, texts[item.labelKey]?.message, item.contexts])).toEqual([
      ['selection-html', 'Save selection as HTML', ['selection']],
      ['selection-markdown', 'Save selection as Markdown', ['selection']],
      ['page-html', 'Save page as HTML', PAGE],
      ['page-markdown', 'Save page as Markdown', PAGE],
      ['page-complete', 'Save complete page', PAGE],
      ['page-screenshot', 'Screenshot: visible area', PAGE],
      ['page-full-screenshot', 'Screenshot: full page', PAGE],
      ['page-bookmark', 'Save bookmark', PAGE],
      ['image-save', 'Save image', ['image']],
      ['link-bookmark', 'Save link as bookmark', ['link']],
      ['edit', 'Edit and save…', PAGE],
    ]);
  });

  it('are those that are not hidden', () => {
    const shown = (contextMenuHiddenItems: string[]) =>
      menuItemsFor(withDefaults({ contextMenuHiddenItems })).map(({ id }) => id);
    expect(shown([])).toEqual(MENU_ITEMS.map(({ id }) => id));
    // From another version, it may have names that are not known here.
    expect(shown(['page-html', 'image-save', 'unknown'])).toEqual(
      MENU_ITEMS.map(({ id }) => id).filter((id) => id !== 'page-html' && id !== 'image-save'),
    );
    expect(shown(MENU_ITEMS.map(({ id }) => id))).toEqual([]);
  });
});

describe('a click', () => {
  const click = (menuItemId: string, info: Partial<MenuClick> = {}) =>
    toMenuRequest({ menuItemId, frameId: 0, ...info }, TAB);

  it.each([
    ['page-html', { action: 'html', content: 'simplified' }],
    ['page-markdown', { action: 'markdown', content: 'simplified' }],
    ['page-complete', { action: 'complete' }],
    ['page-screenshot', { action: 'screenshot' }],
    ['page-full-screenshot', { action: 'fullScreenshot' }],
    ['page-bookmark', { action: 'bookmark' }],
  ])('on %s is about the whole page, also from a frame', (id, request) => {
    expect(click(id, { frameId: 5 })).toEqual({ ...request, source: SOURCE, url: TAB.url });
  });

  it.each([
    ['selection-html', { action: 'html', content: 'selection' }],
    ['selection-markdown', { action: 'markdown', content: 'selection' }],
  ])('on %s is about the frame', (id, request) => {
    expect(click(id, { frameId: 5 })).toEqual({
      ...request,
      source: { ...SOURCE, frameId: 5 },
      url: TAB.url,
    });
  });

  it('on edit is about the page, or about the frame whose selection was clicked', () => {
    const request = { action: 'html', source: SOURCE, url: TAB.url };
    expect(click('edit', { frameId: 5 })).toEqual(request);
    expect(click('edit', { frameId: 5, selectionText: '' })).toEqual(request);
    for (const frameId of [0, 5])
      expect(click('edit', { frameId, selectionText: 'word' })).toEqual({
        ...request,
        source: { ...SOURCE, frameId },
      });
  });

  it('knows whether the window is private, which nobody can ask once the tab is closed', () => {
    for (const incognito of [true, false])
      for (const { id } of MENU_ITEMS)
        expect(toMenuRequest({ menuItemId: id }, { ...TAB, incognito }).source.incognito).toBe(incognito);
  });

  it('on image-save has the address of the image', () => {
    const srcUrl = 'https://img.e.com/a.png';
    expect(click('image-save', { frameId: 5, srcUrl })).toEqual({
      action: 'image',
      source: { ...SOURCE, frameId: 5, targetUrl: srcUrl },
      url: TAB.url,
    });
  });

  it('on link-bookmark has the address of the link, and its text if the browser knows it', () => {
    const linkUrl = 'https://other.org/b';
    const expected = {
      action: 'linkBookmark',
      source: { ...SOURCE, frameId: 5, targetUrl: linkUrl },
    };
    expect(click('link-bookmark', { frameId: 5, linkUrl })).toEqual(expected);
    // Firefox gives the address if a link has no text.
    for (const linkText of ['', ' \n ', linkUrl])
      expect(click('link-bookmark', { frameId: 5, linkUrl, linkText })).toEqual(expected);
    expect(click('link-bookmark', { frameId: 5, linkUrl, linkText: 'B' })).toEqual({
      ...expected,
      source: { ...expected.source, linkText: 'B' },
    });
  });
});

describe('applyMenu', () => {
  /** As the browser keeps it: IDs are unique, and every call takes a moment. */
  let menu: { id: string; [property: string]: unknown }[];
  let duplicates: number;
  const original = fakeBrowser.contextMenus;

  beforeEach(() => {
    fakeBrowser.reset();
    menu = [];
    duplicates = 0;
    const later = () => new Promise((resolve) => setTimeout(resolve, 1));
    vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
    vi.spyOn(browser.contextMenus, 'removeAll').mockImplementation((async () => {
      await later();
      menu = [];
    }) as never);
    vi.spyOn(browser.contextMenus, 'create').mockImplementation(((
      item: (typeof menu)[0],
      done?: () => void,
    ) => {
      if (menu.some(({ id }) => id === item.id)) duplicates++;
      else menu.push(item);
      void later().then(done);
      return item.id;
    }) as never);
  });
  afterEach(() => {
    Object.assign(fakeBrowser, { contextMenus: original });
    vi.restoreAllMocks();
  });

  it('shows the page items on web pages and local files only, the others everywhere', async () => {
    await applyMenu();
    expect(menu.map(({ id, title, contexts }) => ({ id, labelKey: title, contexts }))).toEqual(MENU_ITEMS);
    const pages = ['http://*/*', 'https://*/*', 'file:///*'];
    for (const { id, documentUrlPatterns, targetUrlPatterns } of menu) {
      // The address of a frame can be about:srcdoc or about:blank, which no pattern covers.
      expect(documentUrlPatterns).toEqual(/^page-|^edit$/.test(id) ? pages : undefined);
      // No bookmarks of scripts or mail addresses.
      expect(targetUrlPatterns).toEqual(id === 'link-bookmark' ? pages : undefined);
    }
  });

  it('has each item once after changes in quick succession, and the last one counts', async () => {
    await applyMenu();
    await saveSetting('contextMenuHiddenItems', ['page-html']);
    // The first change takes the longest.
    vi.mocked(browser.contextMenus.removeAll).mockImplementationOnce((async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      menu = [];
    }) as never);
    const first = applyMenu();
    await saveSetting('contextMenuHiddenItems', ['page-markdown']);
    await Promise.all([first, applyMenu(), applyMenu()]);
    expect(menu.map(({ id }) => id)).toEqual(
      MENU_ITEMS.map(({ id }) => id).filter((id) => id !== 'page-markdown'),
    );
    expect(duplicates).toBe(0);
  });

  it('goes on after a failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.mocked(browser.contextMenus.removeAll).mockRejectedValueOnce(new Error('Not now'));
    await applyMenu();
    expect(warn).toHaveBeenCalled();
    await applyMenu();
    expect(menu).toHaveLength(MENU_ITEMS.length);
  });

  it('does nothing without menus, as on an iPhone', async () => {
    Object.assign(fakeBrowser, { contextMenus: undefined });
    await expect(applyMenu()).resolves.toBeUndefined();
  });
});
