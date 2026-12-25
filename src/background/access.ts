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

const WEB_OR_FILE = /^(https?|file):/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
// Chrome's and Firefox's words for missing access
const REFUSED = /^Cannot access |^Missing host permission|^Don't have permissions/;

/**
 * Why a page could not be read or captured. The browsers only tell by their
 * messages, which are not translated. `otherwise` is for all other failures.
 */
export async function classifyPageError(
  url: string,
  error: unknown,
  otherwise: ClipErrorCode = 'convertFailed',
): Promise<ClipErrorCode> {
  if (error instanceof ClipError) return error.code;
  const message = String((error as Error | undefined)?.message);
  if (STORES.some((store) => store.test(url))) return 'restrictedPage';
  if (HAS_SCHEME.test(url) && !WEB_OR_FILE.test(url)) return 'restrictedPage';
  if (message.includes('cannot be scripted')) return 'restrictedPage';
  if (message.includes('file generated is too big')) return 'tooLarge';
  if (message.startsWith('Tab navigated')) return 'tabChanged';
  if (!REFUSED.test(message)) return otherwise;
  const missing = await missingAccess(url);
  if (missing) return missing;
  // Firefox says the same about pages that it protects itself, and Chrome when
  // asked to capture an MHTML file that is open in the tab.
  return message.startsWith('Cannot access ') ? otherwise : 'restrictedPage';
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
