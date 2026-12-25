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
import { extractPageTags, geoTagFromUrl } from '../src/page-tags';

const page = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const jsonLd = (text: string) => `<script type="application/ld+json">${text}</script>`;

describe('extractPageTags', () => {
  it('reads the keywords meta element', () => {
    const doc = page('<meta name="keywords" content="files, tags , ,notes">');
    expect(extractPageTags(doc)).toEqual(['files', 'tags', 'notes']);
  });

  it('reads article:tag meta elements', () => {
    const doc = page(
      '<meta property="article:tag" content="archive"><meta property="article:tag" content="web">',
    );
    expect(extractPageTags(doc)).toEqual(['archive', 'web']);
  });

  it('reads links to tag and category pages', () => {
    const doc = page(
      '<a href="/tags/alpha/">a</a><a href="tag/beta">b</a>' +
        '<a href="https://e.com/category/gamma%20ray">c</a><a href="/categories/delta">d</a>' +
        '<a href="/about">e</a><a href="/tag/epsilon/page/2">f</a>',
    );
    expect(extractPageTags(doc)).toEqual(['alpha', 'beta', 'gamma-ray', 'delta']);
  });

  it('reads JSON-LD keywords as a string or a list', () => {
    const doc = page(
      jsonLd('{"keywords":"one, two"}') + jsonLd('{"keywords":["three","four,five",6]}'),
    );
    expect(extractPageTags(doc)).toEqual(['one', 'two', 'three', 'four', 'five']);
  });

  it('keeps the first of duplicates that differ only in case', () => {
    const doc = page(
      '<meta name="keywords" content="Recipes,recipes"><a href="/tag/RECIPES">r</a>',
    );
    expect(extractPageTags(doc)).toEqual(['Recipes']);
  });

  it('skips malformed JSON-LD', () => {
    const doc = page(jsonLd('{oops') + jsonLd('null') + jsonLd('{"keywords":"kept"}'));
    expect(extractPageTags(doc)).toEqual(['kept']);
  });

  it('skips a link with a malformed % address', () => {
    const doc = page('<a href="/tag/100%">bad</a><a href="/tag/good">good</a>');
    expect(extractPageTags(doc)).toEqual(['good']);
  });

  it('replaces characters that do not belong in tags', () => {
    const doc = page(
      '<meta name="keywords" content="C++ & more!,  Über cool ,Тест_1,###,a . b">' +
        '<meta property="article:tag" content="über-cool">',
    );
    expect(extractPageTags(doc)).toEqual(['C-more', 'Über-cool', 'Тест_1', 'a-b']);
  });
});

describe('extractPageTags in other scripts', () => {
  const keywords = (content: string) =>
    extractPageTags(page(`<meta name="keywords" content="${content}">`));

  it.each([
    ['旅行、料理，写真,Ελλάδα', ['旅行', '料理', '写真', 'Ελλάδα']],
    ['سفر، طعام', ['سفر', 'طعام']],
    // These need their combining marks.
    ['हिन्दी,ภาษาไทย,한국어', ['हिन्दी', 'ภาษาไทย', '한국어']],
    ['cafe\u0301,café', ['caf\u00e9']],
    ['می\u200Cخواهم', ['میخواهم']],
    ['🎉,🎉 party', ['party']],
    // The invisible mark that makes an emoji colourful is not a tag.
    ['❤️,I ❤️ tea', ['I-tea']],
    // Keycap emoji: the digit stays, the invisible marks do not.
    ['1️⃣ step,#️⃣', ['1-step']],
  ])('reads %s', (content, tags) => {
    expect(keywords(content)).toEqual(tags);
  });

  it('reads a link to a tag page', () => {
    expect(extractPageTags(page('<a href="/tag/%E7%8C%AB">cat</a>'))).toEqual(['猫']);
  });

  it('splits JSON-LD keywords at the commas of other scripts', () => {
    const doc = page(jsonLd('{"keywords":"旅行、料理，写真،طعام"}'));
    expect(extractPageTags(doc)).toEqual(['旅行', '料理', '写真', 'طعام']);
  });
});

describe('geoTagFromUrl', () => {
  it.each([
    ['https://www.google.de/maps/@48.1401285,11.5732137,15.25z', '8FWH4HRF+37'],
    ['https://maps.google.co.uk/maps/@48.1401285,11.5732137,15z', '8FWH4HRF+37'],
    ['https://www.openstreetmap.org/#map=17/48.13504/11.59057', '8FWH4HPR+26'],
    // The latitude is exactly on a cell edge, so it belongs to the cell above (G8).
    ['https://wego.here.com/?map=-20.80625,-49.37421,16,normal', '58FG5JVG+G8'],
  ])('encodes the place in %s', (url, code) => {
    expect(geoTagFromUrl(url)).toBe(code);
  });

  it.each([
    'https://example.com/2024/05/12',
    'https://medium.com/@someone,else,3',
    'https://example.com/maps/@48.14,11.57,15z',
    'https://google.example.com/maps/@48.14,11.57,15z',
    'https://www.google.com/search?q=@48.14,11.57',
    'https://www.google.com/maps/@91,11.57,15z',
    'https://www.openstreetmap.org/#map=17/48.13/181',
    'https://www.openstreetmap.org/about',
    'not an address',
  ])('returns nothing for %s', (url) => {
    expect(geoTagFromUrl(url)).toBeUndefined();
  });
});
