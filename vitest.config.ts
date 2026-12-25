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

import path from 'node:path';
import { defineConfig } from 'vitest/config';
import { WxtVitest } from 'wxt/testing/vitest-plugin';

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        // No extension globals here: this proves the package works without them.
        test: {
          name: 'clip-core',
          environment: 'jsdom',
          include: ['packages/clip-core/tests/**/*.test.ts'],
        },
      },
      {
        plugins: [WxtVitest()],
        resolve: {
          alias: { '#workspace-host': path.resolve('src/workspace/host-inline.ts') },
        },
        test: {
          name: 'extension',
          environment: 'jsdom',
          include: ['tests/**/*.test.ts'],
          exclude: ['tests/build.test.ts'],
        },
      },
      {
        // Reads build/, so it only runs after the builds (npm run test:build).
        test: {
          name: 'build',
          environment: 'node',
          include: ['tests/build.test.ts'],
        },
      },
    ],
  },
});
