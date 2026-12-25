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
import type { ClipRequest } from './types';

/** Messages to the background. Every message has a target. */
export type BackgroundMessage =
  // answered with a JobResult
  | { target: 'background'; type: 'run'; request: ClipRequest }
  | { target: 'background'; type: 'open-workspace' }
  | { target: 'background'; type: 'clear-error' };

/**
 * Whether a page of this extension or its background sent the message. Scripts
 * injected into web pages carry the extension's ID as well, but the page's address.
 */
export function isOwnMessage(sender: { id?: string; url?: string }): boolean {
  // Not `sender.origin`: Chromium leaves it out for the service worker.
  const ownPages = browser.runtime.getURL('/');
  return sender.id === browser.runtime.id && !!sender.url?.startsWith(ownPages);
}
