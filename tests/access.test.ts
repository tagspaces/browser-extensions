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

import { afterEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { classifyPageError, missingAccess } from '../src/background/access';
import { ClipError } from '../src/shared/types';

const BLOCKED = new Error('Cannot access contents of the page');

/** What the user has allowed. */
function allow({ sites = true, files = false }) {
  const contains = vi.fn(async () => sites);
  vi.spyOn(browser.permissions, 'contains').mockImplementation(contains as never);
  vi.spyOn(browser.extension, 'isAllowedFileSchemeAccess').mockImplementation(
    (async () => files) as never,
  );
  return contains;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('missingAccess', () => {
  it('asks for the site without its port, which match patterns do not have', async () => {
    const contains = allow({ sites: true });
    expect(await missingAccess('http://e.com:8080/a?b#c')).toBe(null);
    expect(contains).toHaveBeenCalledWith({ origins: ['http://e.com/*'] });
  });

  it('reports a site the user has not allowed', async () => {
    allow({ sites: false });
    expect(await missingAccess('https://e.com/')).toBe('noAccess');
  });

  it('reports missing access to local files', async () => {
    allow({ files: false });
    expect(await missingAccess('file:///a.html')).toBe('fileAccess');
    allow({ files: true });
    expect(await missingAccess('file:///a.html')).toBe(null);
  });

  it('counts local files as sites in Firefox, which has no switch for them', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    allow({ sites: true, files: false });
    expect(await missingAccess('file:///a.html')).toBe(null);
    allow({ sites: false, files: false });
    expect(await missingAccess('file:///a.html')).toBe('noAccess');
  });

  it.each(['chrome://settings/', 'about:blank', 'not an address', ''])(
    'has nothing to say about %j',
    async (url) => {
      allow({ sites: false });
      expect(await missingAccess(url)).toBe(null);
    },
  );
});

describe('classifyPageError', () => {
  it.each([
    'chrome://settings',
    'about:addons',
    'chrome-extension://abc/popup.html',
    'https://chromewebstore.google.com/detail/x',
    'https://chrome.google.com/webstore/detail/x',
    'https://microsoftedge.microsoft.com/addons/detail/x',
    'https://addons.mozilla.org/firefox/',
    '',
  ])('%j is a page of the browser', async (url) => {
    allow({ sites: false });
    expect(await classifyPageError(url, BLOCKED)).toBe('restrictedPage');
  });

  it('names missing access', async () => {
    allow({ sites: false, files: false });
    expect(await classifyPageError('file:///a.html', BLOCKED)).toBe('fileAccess');
    vi.stubEnv('BROWSER', 'firefox');
    expect(await classifyPageError('https://e.com/', BLOCKED)).toBe('noAccess');
  });

  it('takes a page that cannot be read despite access for a protected one', async () => {
    allow({ sites: true });
    expect(await classifyPageError('https://e.com/', BLOCKED)).toBe('restrictedPage');
  });

  it('does not blame the browser for a page that went away', async () => {
    allow({ sites: true });
    const gone = ['No tab with id: 5.', 'No frame with id 3 in tab with id 5', 'Frame with ID 0 was removed.'];
    for (const message of gone)
      expect(await classifyPageError('https://e.com/', new Error(message))).toBe('convertFailed');
  });

  it('keeps a reason that is known already', async () => {
    allow({ sites: false });
    const error = new ClipError('restrictedPage');
    expect(await classifyPageError('https://e.com/a.pdf', error)).toBe('restrictedPage');
  });
});
