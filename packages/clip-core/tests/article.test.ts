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


import { afterEach, describe, expect, it, vi } from 'vitest';
import { Readability } from '@mozilla/readability';
import { inspectPage, toHtml } from '../src';
import type { ClipOptions } from '../src';

const long = (name: string) =>
  `${name} is a paragraph, long enough to be read as part of an article, with commas, and with ` +
  'more words after them, so that nobody could take it for a caption, a label or a button.';
const p = (name: string) => `<p>${long(name)}</p>`;
const ps = (name: string, count = 8) =>
  Array.from({ length: count }, (_, i) => p(`${name}${i + 1}`)).join('');
const chart = (id = 'chart') =>
  `<svg id="${id}" height="497" style="width: 100%; height: auto;" viewBox="0 0 575 497">` +
  '<g><path d="M0 0L9 9"></path><text x="1" y="2">Score</text></g></svg>';
const figure = (id?: string) => `<figure><div><div>${chart(id)}</div></div></figure>`;

const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const simplify = async (body: string, more: Partial<ClipOptions> = {}) => {
  const html = `<html><head><title>Title of the page</title></head><body>${body}</body></html>`;
  const result = await toHtml(
    { html, url: 'https://e.com/a/b.html' },
    {
      content: 'simplified',
      fetchImage: async () => null,
      createdWith: 'Test',
      clippedAt: '2026-01-02T03:04:05.000Z',
      ...more,
    },
  );
  // Whatever happens, what stands in for a drawing must not show.
  expect(result).not.toMatch(/data-clip|src="data:,/);
  return result;
};
/** The first words of all paragraphs, and the IDs of the drawings, in order. */
const order = (html: string) =>
  Array.from(parse(html).querySelectorAll('p:not(:has(svg)), svg, img'), (el) =>
    el.localName === 'p' ? el.textContent!.split(' ')[0] : el.id || el.getAttribute('src'),
  ).filter(Boolean);
const eight = (name: string) => Array.from({ length: 8 }, (_, i) => `${name}${i + 1}`);

afterEach(() => vi.restoreAllMocks());

describe('a drawing in the article', () => {
  it.each([
    ['in a figure', figure()],
    ['alone', chart()],
    ['in a div without text', `<div><div>${chart()}</div></div>`],
    ['in a paragraph', `<p>${chart()}</p>`],
    ['in a link', `<div><a href="#x">${chart()}</a></div>`],
  ])('is kept %s', async (_name, html) => {
    const doc = parse(await simplify(`<article>${ps('A', 4)}${html}${ps('B', 4)}</article>`));
    expect(doc.querySelectorAll('svg')).toHaveLength(1);
    expect(doc.querySelector('svg')!.outerHTML).toBe(chart());
    const names = order(doc.documentElement.outerHTML);
    expect(names).toEqual(['A1', 'A2', 'A3', 'A4', 'chart', 'B1', 'B2', 'B3', 'B4']);
  });

  it('is kept next to others', async () => {
    const charts = `<div class="charts">${chart('a')}${chart('b')}${chart('c')}</div>`;
    const result = await simplify(`<article>${ps('A', 4)}${charts}${ps('B', 4)}</article>`);
    expect(order(result)).toEqual(['A1', 'A2', 'A3', 'A4', 'a', 'b', 'c', 'B1', 'B2', 'B3', 'B4']);
  });

  it('changes nothing else', async () => {
    const page = (html: string) =>
      `<nav><a href="/">Menu</a></nav><article>${ps('A', 4)}<figure>${html}<figcaption>Caption</figcaption></figure>` +
      `<p>With an icon <svg width="16" height="16"><path></path></svg></p>${ps('B', 4)}</article>`;
    const image = '<img src="https://e.com/i.png">';
    expect(await simplify(page(chart()))).toBe((await simplify(page(image))).replace(image, chart()));
  });

  it('is kept if Readability has to try again', async () => {
    // It leaves out such a class at first.
    const result = await simplify(`<div class="comment">${ps('A', 4)}${chart()}${ps('B', 4)}</div>`);
    expect(order(result)).toEqual(['A1', 'A2', 'A3', 'A4', 'chart', 'B1', 'B2', 'B3', 'B4']);
  });

  it('is still sanitized', async () => {
    const hostile = chart().replace('<g>', '<g onclick="a()"><script>a()</script><a href="javascript:a()"></a>');
    const result = await simplify(`<article>${ps('A', 4)}${hostile}${ps('B', 4)}</article>`);
    expect(result).toContain('Score</text>');
    expect(result).not.toMatch(/a\(\)/);
  });

  it('does not leave anything behind if there is no article', async () => {
    const page = `<article>${ps('A')}${figure()}</article>`;
    const full = await simplify(page, { content: 'full' });
    const parseArticle = vi.spyOn(Readability.prototype, 'parse');
    parseArticle.mockReturnValueOnce(null);
    expect(await simplify(page)).toBe(full);
    parseArticle.mockImplementationOnce(() => {
      throw new Error('broken');
    });
    expect(await simplify(page)).toBe(full);
    expect(await simplify(`<p>short</p>${figure()}`)).toContain(chart());
  });

  // The page could otherwise move its drawings, or have some text replaced by one.
  it('cannot be imitated by the page', async () => {
    const fakes = [0, 1, 5, 8, 9, 10, 99]
      .map((i) => `<p data-clip-part="${i}">${long(`F${i}`)}<img data-clip-part="${i}" src="https://e.com/${i}.png"></p>`)
      .join('');
    const result = await simplify(`<article>${ps('A', 2)}${fakes}${figure()}${ps('B', 2)}</article>`);
    const expected = [0, 1, 5, 8, 9, 10, 99].flatMap((i) => [`F${i}`, `https://e.com/${i}.png`]);
    expect(order(result)).toEqual(['A1', 'A2', ...expected, 'chart', 'B1', 'B2']);
  });

  it('does not change the document that is inspected', () => {
    const html = `<title>Title of the page</title><article>${ps('A')}${figure()}</article>`;
    expect(inspectPage({ html, url: 'https://e.com/' })).toMatchObject({
      readable: true,
      title: 'Title of the page',
    });
  });
});

describe('text next to a drawing that is not in the article', () => {
  // Readability looks for more text only next to the element it picks.
  const column = (html: string) => `<div class="main"><div>${html}</div><div>End</div></div>`;
  const columns = (first: string, second: string) =>
    `<div class="page">${column(first)}${column(second)}</div>`;
  const intro = (inside = figure()) => `${p('I1')}${inside}${p('I2')}`;

  it('is added in front, with the drawing', async () => {
    const result = await simplify(columns(intro(), ps('A', 20)));
    expect(order(result)).toEqual(['I1', 'chart', 'I2', ...Array.from({ length: 20 }, (_, i) => `A${i + 1}`)]);
    expect(parse(result).querySelectorAll('h1')).toHaveLength(1);
    expect(result).toContain(chart());
  });

  it('is added after the article if it stands there', async () => {
    const result = await simplify(columns(ps('A', 20), intro()));
    expect(order(result).slice(-4)).toEqual(['A20', 'I1', 'chart', 'I2']);
  });

  it('is added for an image in a figure', async () => {
    const image = '<figure><img src="i.png"></figure>';
    expect(order(await simplify(columns(intro(image), ps('A', 20)))).slice(0, 4)).toEqual([
      'I1',
      'https://e.com/a/i.png',
      'I2',
      'A1',
    ]);
    // An image outside a figure can be anything.
    expect(await simplify(columns(intro('<img src="i.png">'), ps('A', 20)))).not.toContain('I1');
  });

  it('is cleaned like the rest', async () => {
    const extras =
      '<div hidden><table><tr><td>Hidden data</td></tr></table></div><div aria-hidden="true">Unseen</div>' +
      '<p style="display: none">Undisplayed</p><button>Copy</button><script>a()</script>' +
      `<p onclick="a()" class="x" style="color: red">${long('I3')}</p>`;
    const result = await simplify(columns(`<h1>Title of the page</h1>${intro()}${extras}`, ps('A', 20)));
    expect(order(result).slice(0, 5)).toEqual(['I1', 'chart', 'I2', 'I3', 'A1']);
    expect(result).not.toMatch(/Hidden data|Unseen|Undisplayed|Copy|a\(\)|class="x"|color: red/);
    expect(result.match(/Title of the page/g)).toHaveLength(1);
  });

  it('does not repeat what the article has', async () => {
    const result = await simplify(columns(`${intro()}${p('A3')}`, ps('A', 20)));
    expect(order(result).filter((each) => each === 'A3')).toHaveLength(1);
    expect(order(result).slice(0, 4)).toEqual(['I1', 'chart', 'I2', 'A1']);
    // Nothing new in it, as for a page that has a second version for phones
    const same = await simplify(columns(`${p('A1')}${figure()}${p('A2')}`, ps('A', 20)));
    expect(order(same)).toEqual(Array.from({ length: 20 }, (_, i) => `A${i + 1}`));
  });

  it('is not added if the article has the image already', async () => {
    const image = '<figure><img src="i.png"></figure>';
    const result = await simplify(columns(intro(image), `${ps('A', 10)}${image}${ps('B', 10)}`));
    expect(result).not.toContain('I1');
    expect(parse(result).querySelectorAll('img')).toHaveLength(1);
  });

  it('is added for a single paragraph only next to a drawing', async () => {
    const one = (inside: string) => simplify(columns(`${p('I1')}${inside}`, ps('A', 20)));
    expect(order(await one(figure())).slice(0, 3)).toEqual(['I1', 'chart', 'A1']);
    expect(await one('<figure><img src="i.png"></figure>')).not.toContain('I1');
  });

  // Readability's own numbering starts at the block then.
  it('can be in an element that counts as text', async () => {
    const result = await simplify(columns(`<pre>${intro()}</pre>`, ps('A', 20)));
    expect(order(result).slice(0, 4)).toEqual(['I1', 'chart', 'I2', 'A1']);
    const list = `<title>T</title><body>${columns(`<ul><li>${intro()}</li></ul>`, ps('A', 20))}`;
    expect(order(await simplify(list)).slice(0, 2)).toEqual(['A1', 'A2']);
    expect(inspectPage({ html: list, url: 'https://e.com/' })).toMatchObject({ readable: true, title: 'T' });
  });

  it('does not keep the article from being saved if it fails', async () => {
    const page = columns(intro(), ps('A', 20));
    vi.spyOn(DOMImplementation.prototype, 'createHTMLDocument').mockImplementation(() => {
      throw new Error('broken');
    });
    expect(order(await simplify(page))).toEqual(Array.from({ length: 20 }, (_, i) => `A${i + 1}`));
  });

  it('is not looked for to inspect a page', () => {
    const create = vi.spyOn(DOMImplementation.prototype, 'createHTMLDocument');
    inspectPage({ html: columns(intro(), ps('A', 20)), url: 'https://e.com/', title: 'T' });
    const before = create.mock.calls.length;
    inspectPage({ html: columns(ps('I', 2), ps('A', 20)), url: 'https://e.com/', title: 'T' });
    expect(create.mock.calls.length).toBe(before * 2);
  });

  // A list, in which looking at each figure would take long.
  it('is not looked for behind hundreds of figures', async () => {
    const page = (count: number) => {
      const others = `<a href="/x">${figure('x')}</a>`.repeat(count);
      return `<div>${others}</div>${columns(intro(), ps('A', 20))}`;
    };
    expect(await simplify(page(20))).toContain('I1');
    expect(await simplify(page(300))).not.toContain('I1');
  });

  it('is added once for several drawings', async () => {
    const inside = `${figure('a')}${p('I3')}<div>${p('I4')}${figure('b')}</div>`;
    const result = await simplify(columns(intro(inside), ps('A', 20)));
    expect(order(result).slice(0, 7)).toEqual(['I1', 'a', 'I3', 'I4', 'b', 'I2', 'A1']);
  });

  it('is added if only the elements around both columns mention others', async () => {
    const page = `<div class="body-and-sidebar"><div class="main-with-comments">${column(intro())}</div></div>`;
    const result = await simplify(`<div class="has-ads">${page}${column(ps('A', 20))}</div>`);
    expect(order(result).slice(0, 4)).toEqual(['I1', 'chart', 'I2', 'A1']);
  });

  const teaser = `<h2><a href="/other">Another article</a></h2>${figure()}${p('T')}`;
  const photo = '<figure><img src="i.png"></figure>';
  const item = (end: string, name = 'T') => `${photo}<h3>Another article</h3>${p(name)}${end}`;
  const more = '<a href="/other">Read more</a>';
  it.each([
    ['in a list of other articles', `<section class="latest-news">${`<div class="item">${item(more)}</div>`.repeat(3)}</section>`],
    ['in a list of drawings', `<section>${`<div>${figure()}${p('T')}</div>`.repeat(3)}</section>`],
    ['in a grid with columns', `<div><div>${intro()}</div></div><div><div>${intro()}</div></div>`],
    ['in <ul>', `<ul>${`<li>${item('')}</li>`.repeat(3)}</ul>`],
    ['in an item of <ul>', `<ul><li>${intro()}</li></ul>`],
    ['with an offer', `<div class="box">${figure()}${p('T')}${p('U')}<a href="https://shop.com/">Buy now</a></div>`],
    ['with an offer in a paragraph', `<div>${figure()}${p('T')}<p><a href="https://shop.com/">Buy now</a></p></div>`],
    ['with a portrait', `<div class="box">${photo}${p('T')}</div>`],
    ['in <aside>', `<aside>${intro()}</aside>`],
    ['in <nav>', `<nav>${intro()}</nav>`],
    ['in <footer>', `<footer><div>${intro()}</div></footer>`],
    ['in <header>', `<header><div>${intro()}</div></header>`],
    ['with the role of an <aside>', `<div role="complementary"><div>${intro()}</div></div>`],
    ['that is hidden', `<div hidden><div>${intro()}</div></div>`],
    ['that is not displayed', `<div style="display: none"><div>${intro()}</div></div>`],
    ['that is not visible', `<div style="visibility: hidden"><div>${intro()}</div></div>`],
    ['that screen readers skip', `<div aria-hidden="true"><div>${intro()}</div></div>`],
    ['in related articles', `<section class="related-articles"><div>${intro()}</div></section>`],
    ['in an advertisement', `<div class="ad-slot"><div>${intro()}</div></div>`],
    ['about the author', `<div class="postAuthor">${intro()}</div>`],
    ['in another <article>', `<article>${intro()}</article>`],
    ['with a link as its heading', `<div>${teaser}</div>`],
    ['with a figure that links to another page', `<div><a href="/other">${figure()}</a>${p('T')}</div>`],
    ['that is mostly links', `<div>${figure()}<p><a href="/x">${long('T')}</a></p></div>`],
    ['with short text only', `<div>${figure()}<p>Buy now, only today.</p></div>`],
    ['with long text only further away', `<div>${p('T')}<div>${figure()}<p>A caption</p></div></div>`],
    ['with long text that is no paragraph beside it', `<div>${figure()}<div><section>${p('T')}</section></div></div>`],
  ])('is left out %s', async (_name, html) => {
    const article = column(ps('A', 20));
    const without = await simplify(`<div>${article}</div>`);
    expect(without).toContain('A20');
    expect(await simplify(`<div>${article}<div>${html}</div></div>`)).toBe(without);
    expect(await simplify(`<div><div>${html}</div>${article}</div>`)).toBe(without);
  });

  it('is not added for something Readability has cut out of the article', async () => {
    const cut = `<div class="sponsor-widget">${figure()}</div><p class="sponsor">${long('S')}</p>`;
    const result = await simplify(`<article>${ps('A')}${cut}</article>`);
    expect(order(result)).toEqual(eight('A'));
  });

  it.each(['media', 'meta', 'scroll', 'shopping', 'contact', 'tags'])(
    'does not come back at the end if Readability cuts "%s" out of the middle',
    async (name) => {
      for (const inside of [photo, figure()]) {
        const cut = `<div class="${name}">${inside}${p('X1')}${p('X2')}</div>`;
        for (const [before, after] of [[6, 6], [0, 8], [8, 0]] as const) {
          const result = await simplify(`<article>${ps('A', before)}${cut}${ps('B', after)}</article>`);
          expect(order(result).join()).not.toMatch(/X\d|chart|png/);
        }
      }
    },
  );

  it('is added if something else in the page has an image and a short text', async () => {
    const footer = `<div class="foot"><img src="logo.png"><p>(c) Firm</p></div>`;
    const result = await simplify(`<div>${column(intro())}${column(ps('A', 20))}${footer}</div>`);
    expect(order(result).slice(0, 4)).toEqual(['I1', 'chart', 'I2', 'A1']);
  });

  it.each([
    ['long text', `<p>${long('T')}</p>`],
    ['a heading in a link', '<a href="/other"><h3>Title</h3></a><p>Short</p>'],
    ['a link in a heading', '<h3><a href="/other">Title</a></h3><p>Short</p>'],
  ])('is not added if there are others like it, with %s', async (_name, text) => {
    const other = column(`<img src="t.png">${text}`);
    const result = await simplify(`<div>${column(intro())}${column(ps('A', 20))}${other}</div>`);
    expect(result).not.toContain('I1');
  });

  it('is left out if the article has an element of its own without it', async () => {
    const inArticle = (name: string) =>
      simplify(`<div>${column(intro())}<${name}>${column(ps('A', 20))}</${name}></div>`);
    for (const name of ['article', 'main']) expect(await inArticle(name)).not.toContain('I1');
    expect(await inArticle('div')).toContain('I1');
  });
});

// Readability removes elements for words such as "media" in their class.
describe('an image in the article', () => {
  const image = '<img src="i.png" alt="Shelf">';
  const captioned = `<figure class="x1_imageWithCaption">${image}<figcaption>Caption</figcaption></figure>`;
  const around = (html: string) => `<div class="body">${ps('A', 4)}${html}${ps('B', 4)}</div>`;
  const ALL = ['A1', 'A2', 'A3', 'A4', 'https://e.com/a/i.png', 'B1', 'B2', 'B3', 'B4'];

  it.each([
    ['a figure in a column for media', `<div class="PA4F1q_media-column">${captioned}</div>`],
    ['a figure in several elements', `<div class="mediaWrap"><div class="widget"><div class="scroll-x">${captioned}</div></div></div>`],
    ['an image without a figure', `<div class="media">${image}</div>`],
    ['an image that links to a larger one', `<div class="meta">${captioned.replace(image, `<a href="large.png">${image}</a>`)}</div>`],
    ['an element in the figure', `<figure><div class="media">${image}</div><figcaption>Caption</figcaption></figure>`],
    ['an ID', `<div id="media">${captioned}</div>`],
  ])('is kept in %s', async (_name, html) => {
    const result = await simplify(around(html));
    expect(order(result)).toEqual(ALL);
    expect(result.includes('Caption</figcaption>')).toBe(html.includes('Caption</figcaption>'));
    expect(result).not.toContain('class="body"');
  });

  it('is kept in a page that is made of cards', async () => {
    const card = (html: string) => `<div class="card-body">${html}</div>`;
    const media = `<div class="media-container">${captioned}</div>`;
    const body = `<div>${card(`${ps('A', 4)}${media}${ps('B', 4)}`)}</div>`;
    expect(order(await simplify(body))).toEqual(ALL);
  });

  it('is kept beside a hidden one', async () => {
    const hidden = '<img src="placeholder.png" hidden>';
    const html = `<div class="media">${hidden}${captioned}</div>`;
    expect(order(await simplify(around(html)))).toEqual(ALL);
  });

  it('is kept in a figure that links to a place in the page', async () => {
    const linked = captioned.replace(image, `<a href="#large">${image}</a>`);
    expect(order(await simplify(around(`<div class="media">${linked}</div>`)))).toEqual(ALL);
  });

  it.each(['promo-box', 'newsletter', 'author-box', 'teaser'])(
    'is left out in "%s" with long text of its own',
    async (name) => {
      const media = `<div class="media">${captioned}</div>`;
      for (const inside of [`${media}${ps('N', 2)}`, `<div>${media}${ps('N', 2)}</div>`]) {
        const result = await simplify(around(`<section class="${name}">${inside}</section>`));
        expect(result).not.toContain('i.png');
        expect(result).toContain('B4');
      }
    },
  );

  it('is looked at only once per figure', async () => {
    const count = 300;
    const links = Array.from({ length: count }, (_, i) => `<a href="${i}.png"><img src="${i}.png"></a>`);
    const search = vi.spyOn(Element.prototype, 'querySelector');
    await simplify(around(`<figure class="media">${links.join('')}</figure>`));
    expect(search.mock.calls.length).toBeLessThan(count * 20);
  });

  it('is kept if it is a drawing', async () => {
    const result = await simplify(around(`<div class="chart-widget">${figure()}</div>`));
    expect(order(result)).toEqual(ALL.map((name) => (name.includes('png') ? 'chart' : name)));
    expect(result).toContain(chart());
  });

  it('leaves nothing of that in the result', async () => {
    const own = `<div class="media" id="media-1" data-clip-id="x">${captioned}</div>`;
    const inner = `<div id="scroll"><div id="media-2">${captioned}</div></div>`;
    const doc = parse(await simplify(around(own + inner)));
    // Readability gives an element the ID of the one around it that it removes.
    const ids = Array.from(doc.querySelectorAll('figure'), (el) => el.parentElement!.id);
    expect(ids).toEqual(['media-1', 'scroll']);
    expect(Array.from(doc.querySelectorAll('[class]'), (el) => el.className)).toEqual(['page']);
    expect(doc.querySelector('[id=""], [data-clip-id]')).toBeNull();
  });

  it.each(['pageMedia', 'mediaPage', 'page_media media', 'media-page'])(
    'does not leave the class "%s"',
    async (name) => {
      const doc = parse(await simplify(around(`<div class="${name}">${captioned}</div>`)));
      expect(doc.querySelector('figure')).not.toBeNull();
      expect(Array.from(doc.querySelectorAll('[class]'), (el) => el.className)).toEqual(['page']);
    },
  );

  it('is not added a second time next to the article', async () => {
    const column = (html: string) => `<div class="main"><div>${html}</div><div>End</div></div>`;
    const media = `<div class="media-column">${captioned}</div>`;
    const article = column(`${ps('A', 20)}${media}${p('B')}`);
    const page = `<div>${column(`${p('I1')}${media}${p('I2')}`)}${article}</div>`;
    expect(order(await simplify(page))).toEqual([
      ...Array.from({ length: 20 }, (_, i) => `A${i + 1}`),
      'https://e.com/a/i.png',
      'B',
    ]);
  });

  it.each([
    ['icons of social media', `<div class="social-media">${captioned}${captioned}</div>`],
    ['an advertisement', `<div class="ad-media">${captioned}</div>`],
    ['an image in an advertisement', `<div class="promo"><div class="media">${captioned}</div></div>`],
    ['a portrait', `<div class="author"><div class="media">${captioned}</div></div>`],
    ['an image that links to another page', `<div class="media"><a href="/other">${captioned}</a></div>`],
    ['related articles', `<div class="related"><h3>More</h3><div class="media"><a href="/other">${captioned}</a></div><p>Other</p></div>`],
    ['an image with text beside it', `<div class="media">${captioned}<p>About the author, and what they do.</p></div>`],
    ['a hidden image', `<div class="media" hidden>${captioned}</div>`],
    ['an image beside one that links to another page', `<div class="media"><div>${captioned}</div><a href="/other">${captioned}</a></div>`],
    // Readability alone would keep these if they had no name.
    ['a single image that links to another page', `<div class="media"><div><a href="/other">${image}</a></div></div>`],
    ['images of which one links to another page', `<div class="media"><div>${image}</div><div><a href="/other">${image}</a></div></div>`],
    ['an image in an element for authors', `<div class="authors"><div class="media">${captioned}</div></div>`],
    ...['adslot', 'adbox', 'adunit-2', 'adsbygoogle'].map((name) => [
      `an advertisement in "${name}"`,
      `<div class="media"><div class="${name}">${captioned}</div></div>`,
    ]),
    ...['href="#"', 'href="#share"', 'href="javascript:print()"', ''].map((href) => [
      `a control, <a ${href}>`,
      `<div class="media"><div><a ${href}>${image}</a></div></div>`,
    ]),
  ])('is still left out: %s', async (_name, html) => {
    expect(await simplify(around(html))).toBe(await simplify(around('')));
  });
});

// Readability removes elements with more than two images per paragraph.
describe('several figures in one element', () => {
  const fig = (name: string, more = '') =>
    `<figure><img src="${name}.png"><figcaption>Caption ${name}</figcaption>${more}</figure>`;
  const linked = (name: string) => `<figure><a href="/other"><img src="${name}.png"></a></figure>`;
  /** Enough text for Readability not to mind the link. */
  const teaser = (before: string, after = '', beside = '') =>
    `<figure><img src="t.png">${beside}<figcaption>${before} ${'What the other article is about. '.repeat(4)}${after}</figcaption></figure>`;
  const link = (text: string) => `<a href="/other">${text}</a>`;
  const around = (html: string) => `<div class="body">${ps('A', 4)}${html}${ps('B', 4)}</div>`;
  const images = async (html: string) =>
    order(await simplify(around(html)))
      .filter((name) => name?.includes('/') || name === 'chart')
      .map((name) => name!.replace(/.*\/|\.png/g, ''));

  it.each([
    ['in a row', `<div class="x">${fig('1')}${fig('2')}</div>`, ['1', '2']],
    ['many', `<div>${[1, 2, 3, 4, 5].map((n) => fig(`${n}`)).join('')}</div>`, ['1', '2', '3', '4', '5']],
    ['in columns', `<div class="x"><div>${fig('1')}</div><div>${fig('2')}</div></div>`, ['1', '2']],
    ['in rows of columns', `<div><div>${fig('1')}${fig('2')}</div><div>${fig('3')}${fig('4')}</div></div>`, ['1', '2', '3', '4']],
    ['with links to larger images', `<div>${fig('1')}${fig('2').replace(/(<img[^>]*>)/, '<a href="large.jpg">$1</a>')}</div>`, ['1', '2']],
    ['with several images in one', `<div><figure><img src="1.png"><img src="2.png"></figure>${fig('3')}</div>`, ['1', '2', '3']],
    ['with a drawing', `<div>${fig('1')}${fig('2')}${fig('3')}${figure()}</div>`, ['1', '2', '3', 'chart']],
    ['with a credit that is a link', `<div>${fig('1')}${teaser(link('Jane'))}</div>`, ['1', 't']],
    ['with a link to the photographer', `<div>${fig('1')}${fig('2', '<p>Photo, taken in the morning: <a href="/jane">Jane</a></p>')}${fig('3')}</div>`, ['1', '2', '3']],
    ['with a harmless name', `<div class="media-row">${fig('1')}${fig('2')}</div>`, ['1', '2']],
  ])('are kept %s', async (_name, html, expected) => {
    expect(await images(html)).toEqual(expected);
  });

  it('leave nothing of what keeps them in the result', async () => {
    const row = `<div class="x">${fig('1')}${fig('2')}</div>`;
    const doc = parse(await simplify(around(row)));
    const shown = Array.from(doc.querySelectorAll('figure'), (el) =>
      Array.from(el.querySelectorAll('*'), (child) => child.localName).join(),
    );
    expect(shown).toEqual(['img,figcaption', 'img,figcaption']);
    expect(Array.from(doc.querySelectorAll('p')).filter((el) => !el.textContent!.trim())).toEqual([]);
  });

  it.each([
    ['links to other pages', `<div class="x">${linked('1')}${linked('2')}${linked('3')}</div>`],
    ['one that links to another page', `<div class="x">${fig('1')}${fig('2')}${linked('3')}</div>`],
    ['others beside them that link to other pages', `<div><div>${fig('1')}${fig('2')}</div><div>${linked('3')}${linked('4')}</div></div>`],
    ['one that is hidden', `<div class="x">${fig('1')}${fig('2')}${fig('3').replace('<figure', '<figure hidden')}</div>`],
    ['an image without a figure', `<div class="x">${fig('1')}${fig('2')}<img src="3.png"></div>`],
    ['text beside them', `<div class="x"><h3>More to read</h3>${fig('1')}${fig('2')}</div>`],
    ['a name for teasers', `<div class="teasers">${fig('1')}${fig('2')}</div>`],
    ['a name for teasers around them', `<div class="partners"><div>${fig('1')}${fig('2')}</div></div>`],
    ['a name for partners on one', `<div class="x">${fig('1')}${fig('2').replace('<figure', '<figure class="partners"')}</div>`],
    ['a link without text beside one', `<div>${fig('1')}${fig('2')}<div>${fig('3')}${link('')}</div></div>`],
    ['a link without text over one', `<div>${fig('1')}${fig('2', link(''))}</div>`],
    ['articles with a title and a text', `<div class="x">${[1, 2, 3].map((n) => `<div>${linked(`${n}`)}<h3><a href="/other">Title</a></h3></div>`).join('')}</div>`],
  ])('are still left out with %s', async (_name, html) => {
    expect(await images(html)).toEqual([]);
  });

  it.each([
    ['a link over each of them', teaser('<b>Title</b>', '', link(''))],
    ['a title that is a link', teaser(link('Title'))],
    ['a heading that is a link', teaser(`<h3>${link('Title')}</h3>`)],
    ['a category before the title', teaser(`<span>News</span> ${link('Title')}`)],
    ['a date before the title', teaser(`<time>May 4</time> ${link('Title')}`)],
    ['a link to more at the end', teaser('<b>Title</b>', link('Read more'))],
    ['a heading and a link to more at the end', teaser('<h3>Title</h3>', link('Read more'))],
  ])('are still left out if they are teasers with %s', async (_name, item) => {
    const grid = `<div class="grid">${item.repeat(3)}</div>`;
    for (const html of [grid, `<h2>More stories</h2>${grid}`, `<div><h2>More stories</h2>${grid}</div>`])
      expect(await images(html)).toEqual([]);
  });
});
