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

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { detailOf, reasonOf } from '../src/shared/reasons';
import { OwnError } from '../src/shared/types';

beforeEach(() => {
  vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
});

describe('the reason', () => {
  it.each([
    [{ error: 'saveFailed' }, 'errorSaveFailed'],
    // The same as in place of the preview
    [{ error: 'noContent' }, 'noContentExtracted'],
    [{ error: 'saveFailed', detail: 'FILE_ACCESS_DENIED' }, 'errorSaveFailed (FILE_ACCESS_DENIED)'],
    [{ error: 'noSpace', detail: 'FILE_NO_SPACE' }, 'errorNoSpace (FILE_NO_SPACE)'],
    [{ error: 'subfolderFailed', detail: 'FILE_FAILED' }, 'errorSubfolderFailed (FILE_FAILED)'],
  ] as const)('of %j', (failure, text) => expect(reasonOf(failure)).toBe(text));
});

describe('what the browser says', () => {
  it.each([
    ['FILE_FAILED', 'FILE_FAILED'],
    [' Two\n\tlines\u0000 ', 'Two lines'],
    // Firefox puts the address of a file it may not load into its message.
    ['Error processing url: Error: Access denied for URL https://e.com/a?b', 'Error processing url: Error: Access denied for URL …'],
    ['Could not open the file at /Users/me/My Clips/a b.html', 'Could not open the file at …'],
    ['Could not open "C:\\My Clips\\a b.html": no access', 'Could not open …'],
    ['a'.repeat(150), 'a'.repeat(150)],
    ['🎉'.repeat(151), `${'🎉'.repeat(149)}…`],
  ])('is one short line without an address or a path: %j', (message, detail) => {
    expect(detailOf(new Error(message))).toBe(detail);
  });

  it.each([new Error(''), undefined, null, {}, new OwnError('Ours')])('may be nothing: %j', (error) => {
    expect(detailOf(error)).toBeUndefined();
  });
});
