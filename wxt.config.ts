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

import { existsSync } from 'node:fs';
import { cp, mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { defineConfig } from 'wxt';

const ICONS = {
  16: 'images/icon-16.png',
  48: 'images/icon-48.png',
  128: 'images/icon-128.png',
};

// Where `npm run package` puts its files, seen from here
const PACKAGES = '../builds';

// Chrome only knows these languages without the country. The folders have the names that
// Transifex uses, so the build has them under both.
const SHORT_NAMES: Record<string, string> = { da_DK: 'da', id_ID: 'id', nl_NL: 'nl', sk_SK: 'sk' };

// The libraries in the build, and where their licenses are. That of the icons is in public/.
const LICENSES = {
  dompurify: 'dompurify/LICENSE',
  readability: '@mozilla/readability/LICENSE.md',
  turndown: 'turndown/LICENSE',
  'open-location-code': 'open-location-code-typescript/LICENSE',
};

export default defineConfig({
  srcDir: 'src',
  publicDir: 'public',
  outDir: 'build',
  outDirTemplate: '{{browser}}{{modeSuffix}}',
  manifestVersion: 3,
  suppressWarnings: { firefoxDataCollection: true },
  zip: {
    // Relative to outDir
    artifactTemplate: `../${PACKAGES}/tagspaces-{{browser}}-{{version}}.zip`,
    // Mozilla's reviewers build the extension from this one. Only what that takes is in it.
    sourcesTemplate: `../${PACKAGES}/tagspaces-firefox-{{version}}-sources.zip`,
    includeSources: [
      'LICENSE',
      'README.md',
      '_locales/*/messages.json',
      'package-lock.json',
      'package.json',
      'packages/**',
      'public/**',
      'src/**',
      'tsconfig.json',
      'wxt.config.ts',
    ],
    excludeSources: ['packages/*/tests/**'],
  },
  vite: ({ browser }) => ({
    resolve: {
      alias: {
        // Only Chrome needs a separate page, and its background script must
        // stay free of the conversion libraries.
        '#workspace-host': path.resolve(
          'src/workspace',
          browser === 'chrome' ? 'host-offscreen.ts' : 'host-inline.ts',
        ),
      },
    },
  }),
  manifest: ({ browser, mode }) => {
    const permissions = ['tabs', 'activeTab', 'storage', 'scripting', 'contextMenus'];
    if (browser !== 'safari') permissions.push('downloads');
    if (browser === 'chrome') permissions.push('pageCapture', 'offscreen');

    const hosts = ['http://*/', 'https://*/'];
    // Firefox needs it for screenshots. The browser tests need it because they
    // can't click the toolbar button, which would grant activeTab.
    if (browser === 'firefox' || mode === 'e2e') hosts.push('<all_urls>');

    return {
      name: '__MSG_appName__',
      short_name: 'TagSpaces',
      description: '__MSG_appDesc__',
      default_locale: 'en',
      homepage_url: 'https://www.tagspaces.org',
      permissions,
      host_permissions: hosts,
      content_security_policy: {
        extension_pages: "script-src 'self'; object-src 'self'",
      },
      icons: ICONS,
      action: { default_icon: ICONS[128] },
      commands: {
        _execute_action: {
          suggested_key: { default: 'Ctrl+Shift+S', mac: 'Command+Shift+S' },
        },
      },
      ...(browser === 'chrome' && { minimum_chrome_version: '116' }),
      ...(browser === 'firefox' && {
        browser_specific_settings: {
          gecko: { id: 'jid1-FBaMKxTifTSahQ@jetpack', strict_min_version: '128.0' },
        },
      }),
    };
  },
  hooks: {
    // With HTML entrypoints WXT ignores these two keys in `manifest` above.
    'build:manifestGenerated': (wxt, manifest) => {
      manifest.action!.default_title = '__MSG_appLauncher__';
      manifest.options_ui = { page: 'options.html', open_in_tab: true };
      if (wxt.config.browser === 'safari') {
        // `type` is not in WXT's manifest types.
        manifest.background = { scripts: ['background.js'], type: 'module' } as typeof manifest.background;
      }
    },
    'build:done': async (wxt) => {
      // _locales stays at the repository root for Transifex and the translate skill.
      for (const folder of await readdir('_locales')) {
        const messages = path.join('_locales', folder, 'messages.json');
        if (!existsSync(messages)) continue;
        const names = [folder, SHORT_NAMES[folder]].filter((name) => name !== undefined);
        for (const name of names)
          await cp(messages, path.join(wxt.config.outDir, '_locales', name, 'messages.json'));
      }
      await cp('LICENSE', path.join(wxt.config.outDir, 'LICENSE'));
      for (const [library, license] of Object.entries(LICENSES))
        await cp(
          path.join('node_modules', license),
          path.join(wxt.config.outDir, 'licenses', `${library}.txt`),
        );
    },
    'zip:start': async () => {
      await mkdir(PACKAGES, { recursive: true });
    },
    // tsc only needs one of the two workspace hosts to resolve the import.
    'prepare:tsconfig': (_wxt, { tsconfig }) => {
      tsconfig.compilerOptions.paths['#workspace-host'] = ['../src/workspace/host-inline.ts'];
    },
  },
});
