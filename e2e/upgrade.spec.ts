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

// Whether the browser asks users of 4.1.7 for something new, and turns the extension off
// until they agree.
import { existsSync, readFileSync } from 'node:fs';
import type { browser } from 'wxt/browser';
import { expect, test } from './fixture';

// In functions that run in the extension
declare const chrome: typeof browser;

// Not the test build, which asks for more.
const NEW = 'build/chrome/manifest.json';

/** The browser only finds the texts of a manifest that it has installed. */
const read = (file: string): Record<string, unknown> =>
  JSON.parse(readFileSync(file, 'utf8').replace(/__MSG_\w+__/g, 'Text'));

test('the update from 4.1.7 asks for nothing new', async ({ worker }) => {
  if (!existsSync(NEW)) throw new Error('Run "npm run build:chrome" first.');
  const before = read('e2e/fixtures/manifest-4.1.7.json');
  const after = read(NEW);
  const warnings = (manifest: Record<string, unknown>) =>
    worker.evaluate(
      (text) => chrome.management.getPermissionWarningsByManifest(text),
      JSON.stringify(manifest),
    );

  const known = await warnings(before);
  expect(known).not.toEqual([]);
  expect(await warnings(after)).toEqual(known);

  // It would notice.
  const permissions = [...(after.permissions as string[]), 'bookmarks'];
  expect(await warnings({ ...after, permissions })).not.toEqual(known);
});
