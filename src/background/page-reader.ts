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

import { browser } from 'wxt/browser';
import { ClipError, type CapturedPage, type ClipSource } from '../shared/types';
import { classifyPageError } from './access';

/**
 * Whether two addresses are of one page. What follows # is only a place in the
 * page, unless it has a / or !, as in #/route, #inbox/One or #!route: then a script
 * tells pages apart by it. The tab's address can have parts that the page does not
 * see in its own: text to highlight (after :~:), a user name and a password.
 */
export function isSamePage(first = '', second = ''): boolean {
  const comparable = (address: string) => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return address;
    }
    const [place = ''] = url.hash.split(':~:');
    url.hash = /[/!]/.test(place) ? place : '';
    url.username = url.password = '';
    return url.href;
  };
  return comparable(first) === comparable(second);
}

/** The tab, if it still shows that page. */
export async function expectPage(tabId: number, url: string) {
  const tab = await browser.tabs.get(tabId).catch((error: unknown) => {
    throw new ClipError('tabChanged', error);
  });
  if (!isSamePage(tab.url, url)) throw new ClipError('tabChanged');
  return tab;
}

/**
 * Reads the page in a tab, or in the frame given by `source`. With `selection`,
 * also what is selected there, if that has text or media. Address and title are those
 * of the whole tab, also for a frame.
 */
export async function readPage(
  { tabId, frameId = 0 }: ClipSource,
  options: { selection: boolean },
): Promise<CapturedPage> {
  const before = await browser.tabs.get(tabId);
  try {
    const [injected] = await browser.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      func: readDocument,
      args: [options.selection],
    });
    const read = injected?.result;
    if (!read) throw new Error('The page returned nothing');
    // The browser's own viewer, which only has an empty page to offer.
    if (read.type === 'application/pdf') throw new ClipError('restrictedPage');
    // The script waits for a loading page, which can change its address and title.
    // Or the tab went on to another page, before or after the script.
    const { url = '', title = '' } = await expectPage(tabId, frameId ? before.url! : read.url);
    return {
      html: read.html,
      baseUrl: read.baseUrl,
      selectionHtml: read.selectionHtml,
      title: (!frameId && read.title) || title || read.title,
      url,
    };
  } catch (error) {
    // If the tab went on or was closed, that is the reason.
    await expectPage(tabId, before.url ?? '');
    throw new ClipError(await classifyPageError(before.url ?? '', error), error);
  }
}

/** Runs in the page. The browser sends it there as text, so it can't use anything outside. */
function readDocument(withSelection: boolean) {
  const container = document.createElement('div');
  const selection = withSelection ? getSelection() : null;
  // Firefox can have several ranges.
  for (let i = 0; i < (selection?.rangeCount ?? 0); i++)
    container.append(selection!.getRangeAt(i).cloneContents());
  // It can also be just the break between two paragraphs, or a cursor.
  const visible = container.cloneNode(true) as HTMLElement;
  visible.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
  const hasSelection =
    !!visible.textContent!.trim() || !!visible.querySelector('img, svg, video, audio');
  return {
    html: document.documentElement.outerHTML,
    url: location.href,
    baseUrl: document.baseURI,
    title: document.title,
    type: document.contentType,
    selectionHtml: hasSelection ? container.innerHTML : undefined,
  };
}
