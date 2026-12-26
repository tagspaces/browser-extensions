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

// The right-click menu: its items, and what a click on each of them asks for.
import { browser } from 'wxt/browser';
import { t } from '../shared/i18n';
import { MENU_ITEMS, PAGE, type MenuItem, type MenuItemId } from '../shared/menu-items';
import { loadSettings, type Settings } from '../shared/settings';
import type { ClipRequest } from '../shared/types';

/** What the browser tells about a click. */
export interface MenuClick {
  menuItemId: string | number;
  frameId?: number;
  /** The address of an image. */
  srcUrl?: string;
  linkUrl?: string;
  /** What is selected, if that was clicked. */
  selectionText?: string;
  /** Only in Firefox. */
  linkText?: string;
}

// Where the items for pages appear, and what a link may lead to.
const PAGES = ['http://*/*', 'https://*/*', 'file:///*'];

export function menuItemsFor(settings: Settings): readonly MenuItem[] {
  return MENU_ITEMS.filter(({ id }) => !settings.contextMenuHiddenItems.includes(id));
}

let applying: Promise<void> = Promise.resolve();

/**
 * Builds the menu from the settings. One call after another: the browser refuses an item
 * that is still there. Never rejects.
 */
export function applyMenu(): Promise<void> {
  return inTurn(build);
}

/**
 * Builds the menu if it is gone. Chrome drops it when the extension is turned off, and only
 * starts the background when it is turned on again. Firefox keeps it. Never rejects.
 */
export function restoreMenu(): Promise<void> {
  if (import.meta.env.BROWSER === 'firefox') return Promise.resolve();
  return inTurn(async () => {
    if (!browser.contextMenus) return;
    const [first] = menuItemsFor(await loadSettings());
    if (first && !(await isThere(first))) await build();
  });
}

function inTurn(work: () => Promise<void>): Promise<void> {
  applying = applying.then(work).catch((error: unknown) => {
    console.warn('The right-click menu could not be built', error);
  });
  return applying;
}

/** Whether the browser has an item. It only says so when asked to change it. */
function isThere({ id }: MenuItem): Promise<boolean> {
  return new Promise((resolve) => {
    browser.contextMenus.update(id, {}, () => resolve(!browser.runtime.lastError));
  });
}

async function build(): Promise<void> {
  // Not in Safari on an iPhone
  if (!browser.contextMenus) return;
  const items = menuItemsFor(await loadSettings());
  await browser.contextMenus.removeAll();
  await Promise.all(items.map(create));
}

function create({ id, labelKey, contexts }: MenuItem): Promise<void> {
  return new Promise((resolve) => {
    const item = {
      id,
      title: t(labelKey),
      contexts,
      // Not for the others: the address of a frame can be about:srcdoc or about:blank,
      // which no pattern covers. On a page that is protected, a click says so.
      ...(contexts === PAGE && { documentUrlPatterns: PAGES }),
      ...(id === 'link-bookmark' && { targetUrlPatterns: PAGES }),
    };
    browser.contextMenus.create(item as Parameters<typeof browser.contextMenus.create>[0], () => {
      const { lastError } = browser.runtime;
      // The others are of use without it.
      if (lastError) console.warn(`${id} is missing in the menu`, lastError.message);
      resolve();
    });
  });
}

/** `tab` is the one that was clicked, with its address at that moment. */
export function toMenuRequest(
  info: MenuClick,
  tab: { id: number; windowId: number; url?: string; incognito?: boolean },
): ClipRequest {
  const { frameId, srcUrl, linkUrl } = info;
  const source = { tabId: tab.id, windowId: tab.windowId, incognito: tab.incognito };
  // Another page that came meanwhile is not saved in its place.
  const { url } = tab;
  switch (info.menuItemId as MenuItemId) {
    case 'page-html':
      return { action: 'html', content: 'simplified', source, url };
    case 'page-markdown':
      return { action: 'markdown', content: 'simplified', source, url };
    case 'page-complete':
      return { action: 'complete', source, url };
    case 'page-screenshot':
      return { action: 'screenshot', source, url };
    case 'page-full-screenshot':
      return { action: 'fullScreenshot', source, url };
    case 'page-bookmark':
      return { action: 'bookmark', source, url };
    case 'selection-html':
      return { action: 'html', content: 'selection', source: { ...source, frameId }, url };
    case 'selection-markdown':
      return { action: 'markdown', content: 'selection', source: { ...source, frameId }, url };
    case 'image-save':
      return { action: 'image', source: { ...source, frameId, targetUrl: srcUrl }, url };
    case 'link-bookmark': {
      // For a link without text, Firefox gives its address.
      const linkText = info.linkText === linkUrl ? '' : info.linkText?.trim();
      return {
        action: 'linkBookmark',
        source: { ...source, frameId, targetUrl: linkUrl, ...(linkText && { linkText }) },
      };
    }
    case 'edit':
      // For the window with all actions. The frame says that its selection was clicked.
      return {
        action: 'html',
        source: info.selectionText ? { ...source, frameId: frameId ?? 0 } : source,
        url,
      };
    default:
      throw new Error(`Nothing is known of the menu item ${info.menuItemId}`);
  }
}
