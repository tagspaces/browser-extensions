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
 * Reads the page in a tab, or in the frame given by `source`. With `selection`,
 * also what is selected there. Address and title are always those of the tab.
 */
export async function readPage(
  source: ClipSource,
  options: { selection: boolean },
): Promise<CapturedPage> {
  const { url = '', title } = await browser.tabs.get(source.tabId);
  try {
    const [injected] = await browser.scripting.executeScript({
      target: { tabId: source.tabId, frameIds: [source.frameId ?? 0] },
      func: readDocument,
      args: [options.selection],
    });
    const read = injected?.result;
    if (!read) throw new Error('The page returned nothing');
    // The browser's own viewer, which only has an empty page to offer.
    if (read.type === 'application/pdf') throw new ClipError('restrictedPage');
    return {
      html: read.html,
      baseUrl: read.baseUrl,
      selectionHtml: read.selectionHtml,
      title: title || read.title,
      url,
    };
  } catch (error) {
    throw new ClipError(await classifyPageError(url, error), error);
  }
}

/** Runs in the page. The browser sends it there as text, so it can't use anything outside. */
function readDocument(withSelection: boolean) {
  const container = document.createElement('div');
  const selection = withSelection ? getSelection() : null;
  // Firefox can have several ranges.
  for (let i = 0; i < (selection?.rangeCount ?? 0); i++)
    container.append(selection!.getRangeAt(i).cloneContents());
  return {
    html: document.documentElement.outerHTML,
    baseUrl: document.baseURI,
    title: document.title,
    type: document.contentType,
    // Only a cursor in the page leaves this empty.
    selectionHtml: container.innerHTML || undefined,
  };
}
