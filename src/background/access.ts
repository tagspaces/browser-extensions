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
import { ClipError, type ClipErrorCode } from '../shared/types';

// No extension may touch these, whatever access it has.
const STORES = [
  /^https:\/\/chromewebstore\.google\.com\//,
  /^https:\/\/chrome\.google\.com\/webstore(\/|$)/,
  /^https:\/\/microsoftedge\.microsoft\.com\/addons(\/|$)/,
  /^https:\/\/addons\.mozilla\.org\//,
];

/** Why a page could not be read or captured. */
export async function classifyPageError(url: string, error: unknown): Promise<ClipErrorCode> {
  if (error instanceof ClipError) return error.code;
  // The tab or frame was closed or went to another page meanwhile.
  if (/^No (tab|frame) with id|was removed/i.test(String((error as Error)?.message)))
    return 'convertFailed';
  if (STORES.some((store) => store.test(url))) return 'restrictedPage';
  return (await missingAccess(url)) ?? 'restrictedPage';
}

/** What the user would have to allow first, or null if nothing is missing. */
export async function missingAccess(url: string): Promise<'noAccess' | 'fileAccess' | null> {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return null;
  }
  switch (address.protocol) {
    case 'http:':
    case 'https:':
      // Not `host`: a match pattern has no port.
      return (await isAllowed(`${address.protocol}//${address.hostname}/*`)) ? null : 'noAccess';
    case 'file:':
      // Firefox has no switch for files. There, <all_urls> includes them.
      if (import.meta.env.BROWSER === 'firefox')
        return (await isAllowed('file:///*')) ? null : 'noAccess';
      return (await browser.extension.isAllowedFileSchemeAccess()) ? null : 'fileAccess';
    default:
      return null;
  }
}

const isAllowed = (origin: string) => browser.permissions.contains({ origins: [origin] });
