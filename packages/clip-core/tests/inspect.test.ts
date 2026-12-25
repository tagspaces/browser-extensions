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
import { inspectPage } from '../src';
import { sourceFor } from './structure';

const paragraph = `<p>${'Readable words, with commas, in a long sentence. '.repeat(12)}</p>`;
// Sanitizing drops the <head>, so only a title inside the body reaches the article.
const titled = `<body><title>Article title</title><article>${paragraph.repeat(3)}</article></body>`;
const url = 'https://e.com/';

describe('inspectPage', () => {
  it('uses the article title of a readable page', () => {
    expect(inspectPage({ html: titled, url, title: 'Tab' })).toMatchObject({
      readable: true,
      title: 'Article title',
    });
  });

  it('uses the source title when there is a selection', () => {
    const source = { html: titled, url, title: 'Tab', selectionHtml: '<p>x</p>' };
    expect(inspectPage(source).title).toBe('Tab');
  });

  it('uses the source title when the page is not readable', () => {
    const source = { html: '<title>Other</title><p>short</p>', url, title: 'Tab' };
    expect(inspectPage(source)).toEqual({ readable: false, title: 'Tab', tags: [] });
    expect(inspectPage({ html: '', url }).title).toBe('');
  });

  it('reads tags from the raw page and the place from the address', () => {
    expect(inspectPage(sourceFor('article')).tags).toEqual(['clipping', 'web-archive', 'tagging']);
    const ld = '<script type="application/ld+json">{"keywords":"one"}</script>';
    expect(inspectPage({ html: ld, url }).tags).toEqual(['one']);
    expect(inspectPage(sourceFor('map')).geoTag).toBeUndefined();
    const map = 'https://www.google.com/maps/@48.1401285,11.5732137,15z';
    expect(inspectPage({ html: '', url: map }).geoTag).toBe('8FWH4HRF+37');
  });

  it('takes the title from the page only when none is given', () => {
    const html = '<head><title> From the page </title></head><p>short</p>';
    expect(inspectPage({ html, url }).title).toBe('From the page');
    expect(inspectPage({ html, url, title: '' }).title).toBe('');
    expect(inspectPage({ html, url, selectionHtml: '<p>x</p>' }).title).toBe('From the page');
  });
});
