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

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Run `npm run build && npm run build:safari` first.
const manifest = (target: string) =>
  JSON.parse(readFileSync(`build/${target}/manifest.json`, 'utf8'));

const PERMISSIONS: Record<string, string[]> = {
  chrome: [
    'activeTab',
    'contextMenus',
    'downloads',
    'offscreen',
    'pageCapture',
    'scripting',
    'storage',
    'tabs',
  ],
  firefox: ['activeTab', 'contextMenus', 'downloads', 'scripting', 'storage', 'tabs'],
  safari: ['activeTab', 'contextMenus', 'scripting', 'storage', 'tabs'],
};
const WEB = ['http://*/', 'https://*/'];
const HOSTS: Record<string, string[]> = {
  chrome: WEB,
  firefox: [...WEB, '<all_urls>'],
  safari: WEB,
};

describe.each(['chrome', 'firefox', 'safari'])('%s build', (target) => {
  it('opens settings in a tab', () =>
    expect(manifest(target).options_ui).toEqual({ page: 'options.html', open_in_tab: true }));
  it('has the translated toolbar title', () =>
    expect(manifest(target).action.default_title).toBe('__MSG_appLauncher__'));
  it('ships all 35 languages, four of them under two names', () =>
    expect(readdirSync(`build/${target}/_locales`)).toHaveLength(39));
  // `./tx pull --keep-new-files` puts Transifex's version beside ours, for example.
  it('ships nothing else from _locales', () =>
    expect(
      readdirSync(`build/${target}/_locales`, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name !== 'messages.json')
        .map((entry) => entry.name),
    ).toEqual([]));
  it.each([
    ['da', 'da_DK'],
    ['id', 'id_ID'],
    ['nl', 'nl_NL'],
    ['sk', 'sk_SK'],
  ])('has the language %s under the name that Chrome knows', (name, folder) =>
    expect(readFileSync(`build/${target}/_locales/${name}/messages.json`, 'utf8')).toBe(
      readFileSync(`_locales/${folder}/messages.json`, 'utf8'),
    ));
  it('has exactly the agreed permissions', () =>
    expect([...manifest(target).permissions].sort()).toEqual(PERMISSIONS[target]));
  it('has exactly the agreed site access', () =>
    expect(manifest(target).host_permissions).toEqual(HOSTS[target]));
});

// Text of each library that minifying keeps. Finding it in the hidden page proves that.
it.each([
  ['DOMPurify', 'uponSanitizeElement'],
  ['Readability', 'readability-page-1'],
  ['Turndown', 'blankReplacement'],
])('Chrome has %s in the hidden page, not in the background', (_library, text) => {
  const page = readFileSync('build/chrome/offscreen.html', 'utf8');
  const scripts = Array.from(page.matchAll(/(?:src|href)="(\/[^"]+\.js)"/g), ([, path]) =>
    readFileSync(`build/chrome${path}`, 'utf8'),
  );
  expect(scripts.join('\n')).toContain(text);

  const background = readFileSync('build/chrome/background.js', 'utf8');
  expect(background).toContain('offscreen.html'); // it does use the workspace
  expect(background).not.toContain(text);
});

// Minifying removes the notices from the code. Their licenses ask for them to go along.
it.each(['chrome', 'firefox', 'safari'])('ships the licenses of others (%s)', (target) => {
  const license = (library: string) =>
    readFileSync(`build/${target}/licenses/${library}.txt`, 'utf8');
  expect(license('dompurify')).toContain('Apache License');
  expect(license('readability')).toContain('Apache License');
  expect(license('open-location-code')).toContain('Apache License');
  expect(license('turndown')).toContain('Dom Christie');
  expect(license('bootstrap-icons')).toContain('The Bootstrap Authors');
});

it('keeps the Firefox ID and minimum versions', () => {
  expect(manifest('firefox').browser_specific_settings.gecko).toMatchObject({
    id: 'jid1-FBaMKxTifTSahQ@jetpack',
    strict_min_version: '128.0',
  });
  expect(manifest('chrome').minimum_chrome_version).toBe('116');
});
