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
import { largestImageUrl } from '../src';

const largest = (attributes: string) => {
  const html = `<img ${attributes}>`;
  const img = new DOMParser().parseFromString(html, 'text/html').querySelector('img')!;
  return largestImageUrl(img, 'https://e.com/a/');
};

describe('largestImageUrl', () => {
  it.each([
    ['src="s.png"', 'https://e.com/a/s.png'],
    ['src="s.png" srcset="m.png 500w, l.png 900w, n.png 700w"', 'https://e.com/a/l.png'],
    ['src="s.png" srcset="b.png 2x, c.png 3x"', 'https://e.com/a/c.png'],
    ['src="s.png" srcset="b.png 4x, w.png 10w"', 'https://e.com/a/w.png'],
    ['srcset="a.png, b.png 2x,c.png"', 'https://e.com/a/b.png'],
    ['srcset="/i/w_100,h_50/a.png 100w,/i/w_900,h_450/a.png 900w"', 'https://e.com/i/w_900,h_450/a.png'],
    ['srcset="  only.png  "', 'https://e.com/a/only.png'],
    ['src="s.png" srcset="javascript:alert(1) 900w"', 'https://e.com/a/s.png'],
  ])('%s', (attributes, expected) => {
    expect(largest(attributes)).toBe(expected);
  });

  it.each(['', 'src=""', 'srcset=" , "'])('finds nothing in "%s"', (attributes) => {
    expect(largest(attributes)).toBeNull();
  });

  it('reads a hostile srcset quickly', () => {
    const start = performance.now();
    expect(largest(`srcset="${','.repeat(100_000)}"`)).toBeNull();
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
