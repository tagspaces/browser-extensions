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

// The texts of Chromium 145 and Firefox 128
const CHROME = {
  chromeUrl: 'Cannot access a chrome:// URL',
  otherExtension: 'Cannot access a chrome-extension:// URL of different extension',
  gallery: 'The extensions gallery cannot be scripted.',
  newTab: 'The New Tab Page cannot be scripted.',
  policy: 'This page cannot be scripted due to an ExtensionsSettings policy.',
  site:
    'Cannot access contents of the page. ' +
    'Extension manifest must request permission to access the respective host.',
  address:
    'Cannot access contents of url "file:///a.html". ' +
    'Extension manifest must request permission to access this host.',
  capture: "Don't have permissions required to capture this page.",
  tooBig: 'The MHTML file generated is too big.',
  navigated: 'Tab navigated before capture could complete.',
};
const FIREFOX = 'Missing host permission for the tab';

describe('classifyPageError', () => {
  it.each([
    ['chrome://settings', CHROME.chromeUrl],
    ['chrome-extension://abc/popup.html', CHROME.otherExtension],
    ['about:addons', FIREFOX],
    ['https://chromewebstore.google.com/detail/x', CHROME.gallery],
    ['https://chrome.google.com/webstore/detail/x', CHROME.gallery],
    ['https://microsoftedge.microsoft.com/addons/detail/x', CHROME.gallery],
    ['https://addons.mozilla.org/firefox/', FIREFOX],
    // Not in the list of stores or addresses
    ['https://e.com/new-tab', CHROME.newTab],
    ['https://e.com/', CHROME.policy],
  ])('%s is protected (%s)', async (url, message) => {
    allow({ sites: false });
    expect(await classifyPageError(url, new Error(message))).toBe('restrictedPage');
  });

  it.each([
    ['chrome', 'https://e.com/', CHROME.site, 'noAccess'],
    ['chrome', 'https://e.com/', CHROME.capture, 'noAccess'],
    ['chrome', 'file:///a.html', CHROME.address, 'fileAccess'],
    ['chrome', 'file:///a.html', CHROME.capture, 'fileAccess'],
    ['firefox', 'https://e.com/', FIREFOX, 'noAccess'],
    ['firefox', 'https://e.com/', `${FIREFOX} or frames`, 'noAccess'],
  ])('names missing access in %s (%s, %s)', async (name, url, message, code) => {
    vi.stubEnv('BROWSER', name);
    allow({ sites: false, files: false });
    expect(await classifyPageError(url, new Error(message))).toBe(code);
  });

  it('knows that Firefox refuses its protected sites despite access', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    allow({ sites: true });
    expect(await classifyPageError('https://e.com/', new Error(FIREFOX))).toBe('restrictedPage');
  });

  it.each([
    'No tab with id: 5.',
    'No frame with id 3 in tab with id 5',
    'Frame with ID 0 was removed.',
    'Frame with ID 0 is showing error page',
    'Frame with ID 0 is not ready',
    'Tab containing frame with ID 0 was removed.',
    'Failed to generate MHTML.',
    'Failed to create a temporary file.',
    'Invalid tab ID: 5',
    'Invalid frame IDs: [3].',
    "Actor 'ExtensionContent' destroyed before query 'Execute' was resolved",
  ])('blames neither the browser nor missing access for "%s"', async (message) => {
    allow({ sites: false });
    expect(await classifyPageError('https://e.com/', new Error(message))).toBe('convertFailed');
    const code = await classifyPageError('https://e.com/', new Error(message), 'captureFailed');
    expect(code).toBe('captureFailed');
  });

  it('knows that Chrome never captures an opened MHTML file', async () => {
    allow({ sites: true, files: true });
    for (const url of ['file:///a.mhtml', 'https://e.com/a.mhtml']) {
      const code = await classifyPageError(url, new Error(CHROME.capture), 'captureFailed');
      expect(code).toBe('restrictedPage');
    }
  });

  it('names what Chrome says about a capture', async () => {
    allow({ sites: true });
    const classify = (text: string) =>
      classifyPageError('https://e.com/', new Error(text), 'captureFailed');
    expect(await classify(CHROME.tooBig)).toBe('tooLarge');
    expect(await classify(CHROME.navigated)).toBe('tabChanged');
  });

  it('keeps a reason that is known already', async () => {
    allow({ sites: false });
    const error = new ClipError('tooLarge');
    expect(await classifyPageError('chrome://version', error)).toBe('tooLarge');
  });
});
