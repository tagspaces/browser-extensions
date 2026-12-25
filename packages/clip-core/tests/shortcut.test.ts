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
import { toUrlShortcut } from '../src/shortcut';

describe('toUrlShortcut', () => {
  it('keeps line breaks in the address from adding entries', () => {
    expect(toUrlShortcut({ url: 'https://e.com/\r\nX=1' })).toBe(
      '[InternetShortcut]\r\nURL=https://e.com/X=1\r\n',
    );
  });

  it('stores the screenshot as the comment', () => {
    expect(toUrlShortcut({ url: 'https://e.com', screenshot: 'data:x' })).toBe(
      '[InternetShortcut]\r\nURL=https://e.com\r\nCOMMENT=data:x\r\n',
    );
  });
});
