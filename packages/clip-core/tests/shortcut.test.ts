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
import { toHtmlBookmark, toUrlShortcut } from '../src/shortcut';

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

describe('toHtmlBookmark', () => {
  const PICTURE = 'data:image/jpeg;base64,U0hPVA==';
  const bookmark = (more: Partial<Parameters<typeof toHtmlBookmark>[0]> = {}) =>
    toHtmlBookmark({
      title: 'A page',
      url: 'https://e.com/a?b=1&c=2',
      createdWith: 'Test',
      clippedAt: '2026-01-02T03:04:05.000Z',
      ...more,
    });
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');

  it('links to the address as it was checked, not as it was written', () => {
    const doc = parse(bookmark({ url: ' HTTPS://e.com/a b\t' }));
    expect(doc.querySelector('h1 a')!.getAttribute('href')).toBe('https://e.com/a%20b');
  });

  it('has the title as a link, the address as text and the picture as a link', () => {
    const html = bookmark({ screenshot: PICTURE });
    expect(html).toMatch(/^<!DOCTYPE html>\n/);
    const doc = parse(html);
    expect(doc.compatMode).toBe('CSS1Compat');
    expect(doc.querySelector('meta')!.getAttribute('charset')).toBe('utf-8');
    expect(doc.title).toBe('A page');
    expect(Array.from(doc.body.children, ({ tagName }) => tagName)).toEqual(['H1', 'P', 'A']);
    expect(doc.querySelector('h1 > a')!.textContent).toBe('A page');
    expect(doc.querySelector('p')!.textContent).toBe('https://e.com/a?b=1&c=2');
    expect(doc.querySelector('body > a > img')!.getAttribute('src')).toBe(PICTURE);
    const links = Array.from(doc.querySelectorAll('a'), (link) => link.getAttribute('href'));
    expect(links).toEqual(['https://e.com/a?b=1&c=2', 'https://e.com/a?b=1&c=2']);
  });

  it('describes itself as saved pages do', () => {
    const { attributes } = parse(bookmark({ screenshot: PICTURE })).body;
    expect(Array.from(attributes, ({ name, value }) => [name, value])).toEqual([
      ['data-createdwith', 'Test'],
      ['data-sourceurl', 'https://e.com/a?b=1&c=2'],
      ['data-scrappedon', '2026-01-02T03:04:05.000Z'],
      ['data-screenshot', PICTURE],
    ]);
  });

  it('gets by without a picture', () => {
    const doc = parse(bookmark());
    expect(doc.querySelector('img')).toBeNull();
    expect(doc.body.hasAttribute('data-screenshot')).toBe(false);
  });

  it('is called like its address without a title', () => {
    const doc = parse(bookmark({ title: ' \n ' }));
    expect(doc.title).toBe('https://e.com/a?b=1&c=2');
    expect(doc.querySelector('h1 > a')!.textContent).toBe('https://e.com/a?b=1&c=2');
  });

  it.each(['http://e.com/', 'HTTPS://e.com/', 'file:///a/b.html', 'ftp://e.com/a'])(
    'links to %s',
    (url) => {
      const link = parse(bookmark({ url })).querySelector('h1 > a')!;
      expect(link.getAttribute('href')).toBe(new URL(url).href);
    },
  );

  it.each([
    'javascript:alert(1)',
    ' JavaScript:alert(1)',
    'java\nscript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'chrome://version/',
    'about:config',
    'view-source:https://e.com/',
    'no address',
    '',
  ])('shows %j as text only', (url) => {
    const doc = parse(bookmark({ url, screenshot: PICTURE }));
    expect(doc.querySelectorAll('a, script, [href]')).toHaveLength(0);
    expect(doc.querySelector('h1')!.textContent).toBe('A page');
    expect(doc.querySelector('p')!.textContent).toBe(url);
    expect(doc.querySelector('body > img')!.getAttribute('src')).toBe(PICTURE);
  });

  it('takes nothing from the web as HTML', () => {
    const attack = `</title></h1>"'><img src=x onerror=alert(1)><script>alert(1)</script>&lt;b&gt;`;
    const url = `https://e.com/#"><script>alert(1)</script>' onclick="alert(1)`;
    const html = bookmark({ title: attack, url, screenshot: PICTURE });
    const doc = parse(html);
    expect(doc.title).toBe(attack);
    expect(doc.querySelector('h1')!.textContent).toBe(attack);
    expect(doc.querySelector('p')!.textContent).toBe(url);
    expect(doc.body.getAttribute('data-sourceurl')).toBe(url);
    expect(doc.querySelectorAll('img')).toHaveLength(1);
    expect(doc.querySelector('script, [onerror], [onclick], meta[http-equiv]')).toBeNull();
    const target = new URL(url).href;
    for (const link of doc.querySelectorAll('a')) expect(link.getAttribute('href')).toBe(target);
  });

  it('does not let a title pass for the picture, which TagSpaces finds by this text', () => {
    const html = bookmark({ title: 'data-screenshot="data:other"', screenshot: PICTURE });
    expect(html.split('data-screenshot="')).toHaveLength(2);
  });
});
