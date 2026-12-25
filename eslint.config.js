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

import { builtinModules } from 'node:module';
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// clip-core is also meant for other TagSpaces apps, so it must not depend on
// the extension, Electron or Node.
const CLIP_CORE = 'packages/clip-core must work without the extension, Electron and Node.';
const EXTENSION_GLOBALS = ['browser', 'chrome'];

export default tseslint.config(
  {
    ignores: ['build/', '.wxt/', '.output/', 'legacy/', 'safari-xcode/', 'test-results/', 'docs/'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.mjs'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, ...globals.webextensions },
    },
  },
  {
    files: ['packages/clip-core/src/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: builtinModules.map((name) => ({ name, message: CLIP_CORE })),
          patterns: [
            {
              // wxt, Electron, Node, the root src/ folder and its aliases
              regex:
                '^(wxt|@wxt-dev|electron)(/|$)|^node:|^(#|@/|@@/|~/|~~/)|^\\.\\.?/(.*/)?src(/|$)',
              message: CLIP_CORE,
            },
          ],
        },
      ],
      'no-restricted-globals': [
        'error',
        ...[...EXTENSION_GLOBALS, 'process', 'require', 'Buffer', '__dirname', '__filename'].map(
          (name) => ({ name, message: CLIP_CORE }),
        ),
      ],
      // no-restricted-imports does not see import('...')
      'no-restricted-syntax': ['error', { selector: 'ImportExpression', message: CLIP_CORE }],
      'no-restricted-properties': [
        'error',
        ...['globalThis', 'window', 'self'].flatMap((object) =>
          EXTENSION_GLOBALS.map((property) => ({ object, property, message: CLIP_CORE })),
        ),
      ],
    },
  },
);
