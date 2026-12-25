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

import { describe, expect, it } from 'vitest';
import { browser } from 'wxt/browser';
import { isOwnMessage } from '../src/shared/messages';

describe('isOwnMessage', () => {
  const id = browser.runtime.id;

  it("accepts the extension's own pages and its background", () => {
    expect(isOwnMessage({ id, url: `chrome-extension://${id}/popup.html` })).toBe(true);
    // Chromium gives messages of the service worker no origin.
    expect(isOwnMessage({ id, url: `chrome-extension://${id}/background.js` })).toBe(true);
  });

  it('rejects other extensions', () => {
    const url = `chrome-extension://${id}/popup.html`;
    expect(isOwnMessage({ id: 'another-extension', url })).toBe(false);
    expect(isOwnMessage({ url })).toBe(false);
  });

  // Scripts injected into a web page carry the extension's ID too.
  it.each([
    'https://e.com/',
    'about:blank',
    '',
    undefined,
    `chrome-extension://${id}.e.com/`,
    `chrome-extension://${id}`,
    `https://e.com/chrome-extension://${id}/`,
  ])('rejects a script in a page with the address %j', (url) => {
    expect(isOwnMessage({ id, url })).toBe(false);
  });
});
