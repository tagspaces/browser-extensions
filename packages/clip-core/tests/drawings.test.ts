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
import { drawingsIn } from '../src/drawings';

const drawings = (html: string) =>
  drawingsIn(new DOMParser().parseFromString(html, 'text/html')).map((svg) => svg.id);
const LABEL = '<text>2026</text>';

describe('drawingsIn', () => {
  it.each([
    ['a width', '<svg id="a" width="150"></svg>'],
    ['a height', '<svg id="a" height="150px"></svg>'],
    ['a size in its style', '<svg id="a" style="width: 640.5px"></svg>'],
    ['a height and a relative width', '<svg id="a" height="497" style="width: 100%; height: auto" viewBox="0 0 575 497"></svg>'],
    ['a large size in one direction', '<svg id="a" width="600" height="40"></svg>'],
    ['a style that counts more than the attribute', '<svg id="a" width="16" style="width: 300px"></svg>'],
    ['a viewBox and text', `<svg id="a" viewBox="0 0 600 400">${LABEL}</svg>`],
    ['a viewBox with commas', `<svg id="a" viewBox="-5,-5,600,400">${LABEL}</svg>`],
    ['a relative size, a viewBox and text', `<svg id="a" width="100%" height="auto" viewBox="0 0 600 400">${LABEL}</svg>`],
    ['a viewBox in a figure', '<figure><div><svg id="a" viewBox="0 0 600 400"></svg></div></figure>'],
  ])('finds one with %s', (_name, html) => {
    expect(drawings(html)).toEqual(['a']);
  });

  it.each([
    ['of 24 px', '<svg width="24" height="24" viewBox="0 0 24 24"></svg>'],
    ['of 24 px in a figure', `<figure><svg width="24" height="24" viewBox="0 0 512 512">${LABEL}</svg></figure>`],
    ['of 24 px in its style', '<svg style="width: 24px; height: 24px" viewBox="0 0 512 512"></svg>'],
    ['that its style makes small', '<svg width="512" height="512" style="width: 24px; height: 24px"></svg>'],
    ['just below the limit', '<svg width="149.9" height="149"></svg>'],
    ['with a large viewBox and no size', '<svg viewBox="0 0 512 512"></svg>'],
    ['with text that is blank', '<svg viewBox="0 0 512 512"><text> </text></svg>'],
    ['with text that is only defined', `<svg viewBox="0 0 512 512"><defs>${LABEL}</defs></svg>`],
    ['with text that is not displayed', `<svg viewBox="0 0 512 512"><g style="display: none">${LABEL}</g></svg>`],
    ['with a flat viewBox', `<figure><svg viewBox="0 0 600 40">${LABEL}</svg></figure>`],
    ['as large as the text around it', '<figure><svg width="1em" height="1em" viewBox="0 0 512 512"></svg></figure>'],
    ['without anything', '<figure><svg></svg></figure>'],
    ['with a broken viewBox', `<figure><svg viewBox="0 0 a b">${LABEL}</svg></figure>`],
  ])('takes one %s for an icon', (_name, html) => {
    expect(drawings(html)).toEqual([]);
  });

  it.each([
    '<button>$</button>',
    '<nav>$</nav>',
    '<div hidden>$</div>',
    '<div aria-hidden="true"><p>$</p></div>',
    '<div style="display: none">$</div>',
  ])('finds none in %s', (around) => {
    expect(drawings(around.replace('$', '<svg width="600" height="400"></svg>'))).toEqual([]);
  });

  it('finds none that is hidden itself', () => {
    expect(drawings('<svg width="600" aria-hidden="true"></svg><svg width="600" style="display:none"></svg>')).toEqual([]);
  });

  it('counts an SVG inside another one as part of it', () => {
    expect(drawings('<svg id="a" width="600"><svg id="b" width="300"></svg></svg>')).toEqual(['a']);
    expect(drawings('<svg id="a" width="24"><svg id="b" width="300"></svg></svg>')).toEqual([]);
  });
});
