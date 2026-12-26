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

import { describe, expect, it, vi } from 'vitest';
import { inspectPage, toHtml } from '../src';
import type { ClipOptions, PageSource } from '../src';
import {
  HOST,
  imageData,
  legacyOptions,
  outline,
  recording,
  SCREENSHOT,
  sourceFor,
} from './structure';

const PNG = 'data:image/png;base64,AAAA';
const options = (more: Partial<ClipOptions> = {}): ClipOptions => ({
  fetchImage: async () => PNG,
  createdWith: 'Test',
  clippedAt: '2026-01-02T03:04:05.000Z',
  ...more,
});
const page = (html: string, more: Partial<PageSource> = {}): PageSource => ({
  html,
  url: 'https://e.com/a/b.html',
  ...more,
});
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const clip = async (html: string, more: Partial<ClipOptions> = {}, source: Partial<PageSource> = {}) =>
  parse(await toHtml(page(html, source), options(more)));
const attributes = (doc: Document, selector: string, name: string) =>
  Array.from(doc.querySelectorAll(selector), (el) => el.getAttribute(name));
/** What the old extension wrote, with the language of the page. It lost that. */
const withLanguage = (saved: string, name: string) => {
  const doc = parse(saved);
  doc.documentElement.lang = parse(sourceFor(name).html).documentElement.lang;
  return doc.documentElement.outerHTML;
};
const paragraph = `<p>${'Readable words, with commas, in a long sentence. '.repeat(12)}</p>`;
const article = `<nav><a href="/">Menu</a></nav><article>${paragraph}${paragraph}${paragraph}</article>`;

describe('the recordings', () => {
  it.each(['article', 'plain', 'map', 'non-latin'])('%s matches the recording', async (name) => {
    const rec = recording(name);
    for (const mode of ['default', 'full'] as const)
      expect(outline(await toHtml(sourceFor(name), legacyOptions(mode)))).toBe(
        outline(withLanguage(rec.saved(mode).content, name)),
      );
    expect(inspectPage(sourceFor(name)).title).toBe(rec.title);
  });

  // Only "default": the old Full button did nothing while there was a selection.
  it('selection matches the recording', async () => {
    const rec = recording('selection');
    expect(outline(await toHtml(sourceFor('selection'), legacyOptions('default')))).toBe(
      outline(withLanguage(rec.saved('default').content, 'selection')),
    );
    expect(inspectPage(sourceFor('selection')).title).toBe(rec.title);
  });

  // The old extension resolved addresses wrongly, so its recording is corrected
  // to the addresses a browser resolves, with the largest srcset candidate.
  it.each(['default', 'full'] as const)('responsive (%s) uses the right addresses', async (mode) => {
    const expected = parse(withLanguage(recording('responsive').saved(mode).content, 'responsive'));
    const images = {
      Widths: '/assets/pages/large.png',
      Densities: '/assets/pages/two.png',
      'Parent folder': '/assets/img.png',
      Root: '/img.png',
      'No protocol': '/shared/img.png',
      'Same folder': '/assets/pages/near.png',
      'Picture element': '/assets/pages/narrow.png',
    };
    for (const [alt, path] of Object.entries(images))
      expected.querySelector(`img[alt="${alt}"]`)!.setAttribute('src', imageData(path));
    // Relative links are now absolute, against the page's <base href>.
    expected.querySelector('a[href="next.html"]')!.setAttribute('href', `http://${HOST}/assets/pages/next.html`);

    const result = await toHtml(sourceFor('responsive'), legacyOptions(mode));
    expect(outline(result)).toBe(outline(expected.documentElement.outerHTML));
  });
});

describe('toHtml', () => {
  // Readability copies lazy loading attributes into src: try that in the article.
  const trap = '<img class="lazy" src="data:image/gif;base64,R0lGOD" data-src="javascript:a()//.png">';
  const hostile =
    '<html onclick="a()"><head><title>T</title><link rel="stylesheet" href="x.css">' +
    '<meta http-equiv="refresh" content="0;url=javascript:a()"><script>a()</script></head>' +
    `<body onload="a()">${article.replace('</article>', () => `<p>${trap}</p></article>`)}<script>a()</script><iframe src="https://e.com/"></iframe>` +
    '<p onclick="a()">x <a href="javascript:a()">j</a></p><link rel="preload" href="y">' +
    '<object data="javascript:a()"></object><form action="javascript:a()"><button formaction="javascript:a()">b</button></form>' +
    '<svg><a href="javascript:a()"><text>s</text></a></svg><img src="x.png" onerror="a()">' +
    '<img srcset="javascript:a() 900w"></body></html>';
  const active = /<script|<iframe|<link|<object|javascript:|\son[a-z]+=/i;

  it('removes active content', async () => {
    for (const content of ['auto', 'simplified', 'full', 'selection'] as const)
      for (const keepHead of [true, false])
        for (const embedImages of [true, false]) {
          const source = page(hostile, content === 'selection' ? { selectionHtml: hostile } : {});
          const result = await toHtml(source, options({ content, keepHead, embedImages }));
          // data-* values are never followed or run by a browser.
          const live = result.replace(/ data-[\w-]+="[^"]*"/g, '');
          expect(live, `${content} ${keepHead} ${embedImages}`).not.toMatch(active);
        }
  });

  it.each(['javascript://%0aa()//', 'data:text/html,x', 'vbscript://h/'])(
    'does not build addresses from a <base href="%s">',
    async (base) => {
      const html = `<head><base href="${base}"></head><body>${article}<a href="x">x</a></body>`;
      for (const content of ['simplified', 'full'] as const) {
        const result = await toHtml(page(html), options({ content }));
        expect(result).not.toMatch(/javascript:|vbscript:|data:text/i);
      }
      const doc = await clip(html, { content: 'full' });
      expect(attributes(doc, 'a[href$="x"]', 'href')).toEqual(['https://e.com/a/x']);
    },
  );

  it('resolves addresses', async () => {
    const doc = await clip(
      '<img src="../i.png"><img src="i.png"><img src="//h/i.png"><a href="#x">x</a>' +
        '<a href="next.html">n</a><a href="mailto:a@e.com">m</a><a href="">e</a>' +
        '<video src="v.mp4" poster="p.png"></video>',
      { embedImages: false },
    );
    expect(attributes(doc, 'img', 'src')).toEqual([
      'https://e.com/i.png',
      'https://e.com/a/i.png',
      'https://h/i.png',
    ]);
    expect(attributes(doc, 'a', 'href')).toEqual([
      '#x',
      'https://e.com/a/next.html',
      'mailto:a@e.com',
      '',
    ]);
    expect(attributes(doc, 'video', 'src')).toEqual(['https://e.com/a/v.mp4']);
    expect(attributes(doc, 'video', 'poster')).toEqual(['https://e.com/a/p.png']);
  });

  it('respects base href', async () => {
    const doc = await clip('<head><base href="https://cdn.com/x/"></head><img src="i.png">', {
      embedImages: false,
    });
    expect(attributes(doc, 'img', 'src')).toEqual(['https://cdn.com/x/i.png']);
  });

  it('prefers baseUrl over base href', async () => {
    const doc = await clip(
      '<head><base href="sub/"></head><img src="i.png">',
      { embedImages: false },
      { baseUrl: 'https://e.com/a/sub/' },
    );
    expect(attributes(doc, 'img', 'src')).toEqual(['https://e.com/a/sub/i.png']);
  });

  it('resolves addresses in a selection', async () => {
    const selectionHtml = '<a href="x">x</a>';
    const href = async (source: Partial<PageSource>) =>
      attributes(await clip('<p>page</p>', {}, { selectionHtml, ...source }), 'a', 'href');
    expect(await href({})).toEqual(['https://e.com/a/x']);
    expect(await href({ baseUrl: 'https://cdn.com/' })).toEqual(['https://cdn.com/x']);
    // From a frame, which has addresses of its own
    const both = { baseUrl: 'https://cdn.com/', selectionBaseUrl: 'https://frame.com/a/' };
    expect(await href(both)).toEqual(['https://frame.com/a/x']);
    const doc = await clip('<a href="y">y</a>', { content: 'full' }, { selectionHtml, ...both });
    expect(attributes(doc, 'a', 'href')).toEqual(['https://cdn.com/y']);
  });

  it('resolves addresses in the page if the selection is empty', async () => {
    const empty = { selectionHtml: '', selectionBaseUrl: 'https://frame.com/a/' };
    const href = async (source: Partial<PageSource>) =>
      attributes(await clip('<a href="y">y</a>', {}, { ...empty, ...source }), 'a', 'href');
    expect(await href({})).toEqual(['https://e.com/a/y']);
    expect(await href({ baseUrl: 'https://cdn.com/' })).toEqual(['https://cdn.com/y']);
  });

  const inArticle = (html: string) => `<article>${paragraph}${html}${paragraph}${paragraph}</article>`;
  const placeholder = 'data:image/gif;base64,R0lGOD';

  // Readability moves these into src, and resolves them against whatever it is
  // told the document's address is: never the page that runs this code.
  it.each([
    ['img', `<p><img src="${placeholder}" data-src="lazy.jpg" class="lazy"></p>`],
    ['img with an address outside data-*', `<p><img src="${placeholder}" title="lazy.jpg" class="lazy"></p>`],
    ['picture', '<picture data-src="lazy.jpg"><source srcset="s.webp"></picture>'],
    ['figure', '<figure data-src="lazy.jpg"><figcaption>Caption</figcaption></figure>'],
  ])('resolves the lazy address of a %s in an article', async (name, html) => {
    for (const embedImages of [true, false]) {
      const fetchImage = vi.fn(async () => PNG);
      const result = await toHtml(page(inArticle(html)), options({ fetchImage, embedImages }));
      expect(result).not.toContain(location.host);
      expect(fetchImage.mock.calls.flat().join()).not.toContain(location.host);
      if (name === 'picture') continue; // there is no <img> to load
      expect(attributes(parse(result), 'img', 'src')).toEqual([
        embedImages ? PNG : 'https://e.com/a/lazy.jpg',
      ]);
    }
  });

  it('keeps links into the page in an article', async () => {
    const doc = await clip(inArticle('<p><a href="#x">x</a></p>'));
    expect(attributes(doc, 'a[href$="#x"]', 'href')).toEqual(['#x']);
  });

  it.each(['javascript://h/', 'data:text/html,x', 'chrome-extension://id/', 'not an address'])(
    'leaves addresses alone with the unusable baseUrl "%s"',
    async (baseUrl) => {
      const html = inArticle('<figure data-src="lazy.jpg"></figure><p><a href="x">x</a></p>');
      const doc = await clip(html, { embedImages: false }, { baseUrl });
      expect(attributes(doc, 'a', 'href')).toEqual(['x']);
      expect(attributes(doc, 'img', 'src')).toEqual(['lazy.jpg']);
    },
  );

  it('takes the title from the page when none is given', async () => {
    const titled = `<head><title> From &amp;\n the page </title></head><body>${article}</body>`;
    const heading = async (title?: string) =>
      (await clip(titled, {}, { title })).querySelector('h1')?.textContent;
    expect(await heading()).toBe('From & the page');
    expect(await heading('Given')).toBe('Given');
    expect(await heading('')).toBeUndefined();
  });

  it('embeds the largest image', async () => {
    const fetchImage = vi.fn(async () => PNG);
    const doc = await clip('<img src="s.png" srcset="s.png 100w, l.png 900w" sizes="1px">', { fetchImage });
    expect(fetchImage.mock.calls).toEqual([['https://e.com/a/l.png']]);
    expect(attributes(doc, 'img', 'src')).toEqual([PNG]);
    expect(doc.querySelector('[srcset], [sizes]')).toBeNull();
  });

  it('embeds video posters', async () => {
    const doc = await clip('<video poster="p.png"></video>');
    expect(attributes(doc, 'video', 'poster')).toEqual([PNG]);
  });

  it.each([
    ['returns null', async () => null],
    ['fails', async () => Promise.reject(new Error('offline'))],
    ['returns something else', async () => 'data:text/html,x'],
  ])('keeps the address when loading %s', async (_name, fetchImage) => {
    const doc = await clip('<img src="s.png" srcset="l.png 900w">', { fetchImage });
    expect(attributes(doc, 'img', 'src')).toEqual(['https://e.com/a/s.png']);
  });

  it('gives an image without src the largest address', async () => {
    const doc = await clip('<img srcset="s.png 1x, l.png 2x">', { embedImages: false });
    expect(attributes(doc, 'img', 'src')).toEqual(['https://e.com/a/l.png']);
  });

  it('leaves images alone when embedding is off', async () => {
    const fetchImage = vi.fn(async () => PNG);
    const doc = await clip('<img src="s.png" srcset="l.png 9w"><video poster="p.png"></video>', {
      fetchImage,
      embedImages: false,
    });
    expect(fetchImage).not.toHaveBeenCalled();
    expect(attributes(doc, 'img', 'src')).toEqual(['https://e.com/a/s.png']);
  });

  it('loads only web images', async () => {
    const fetched = async (url: string) => {
      const fetchImage = vi.fn(async () => PNG);
      await clip('<img src="ftp://h/i.png"><img src="local.png">', { fetchImage }, { url });
      return fetchImage.mock.calls.flat();
    };
    expect(await fetched('https://e.com/')).toEqual(['https://e.com/local.png']);
    expect(await fetched('file:///d/p.html')).toEqual(['file:///d/local.png']);

    const fetchImage = vi.fn(async () => PNG);
    await clip('<head><base href="file:///etc/"></head><img src="passwd">', { fetchImage });
    expect(fetchImage).not.toHaveBeenCalled();
  });

  const five = '<img src="1"><img src="2"><img src="3"><img src="4"><img src="5">';

  it('limits image count', async () => {
    const fetchImage = vi.fn(async () => PNG);
    await clip(five, { fetchImage, maxInlineImages: 2 });
    expect(fetchImage).toHaveBeenCalledTimes(2);
  });

  it('loads at most 6 images at a time', async () => {
    let open = 0;
    let most = 0;
    const fetchImage = vi.fn(async () => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open--;
      return PNG;
    });
    await clip(five + five + five, { fetchImage });
    expect(most).toBe(6);
    expect(fetchImage).toHaveBeenCalledTimes(15);
  });

  it('starts the next image as soon as one ends, whatever the others do', async () => {
    const hanging = Promise.withResolvers<string>();
    // Five of the first six do not answer.
    const fetchImage = vi.fn((url: string) => (url.endsWith('/hanging') ? hanging.promise : Promise.resolve(PNG)));
    const done = clip('<img src="hanging">'.repeat(5) + five + five, { fetchImage });
    await vi.waitFor(() => expect(fetchImage).toHaveBeenCalledTimes(15));
    hanging.resolve(PNG);
    await done;
  });

  const styled =
    '<head><title>T</title><style>p {}</style></head>' +
    '<body><style>a {}</style><p style="color: red">x</p></body>';

  it('keeps the title and styles with keepHead', async () => {
    const kept = await clip(styled, { keepHead: true });
    expect(kept.querySelector('head title')?.textContent).toBe('T');
    expect(kept.querySelector('head style')?.textContent).toBe('p {}');

    const dropped = await clip(styled, { keepHead: false });
    expect(dropped.querySelector('title')).toBeNull();
    expect(dropped.documentElement.innerHTML).not.toContain('p {}');
  });

  it.each([true, false])('removes all styles with stripStyles (keepHead %s)', async (keepHead) => {
    const result = await toHtml(page(styled), options({ stripStyles: true, keepHead }));
    expect(result).not.toMatch(/<style|style=/);
  });

  it('fits images and SVGs into the page with fitImages', async () => {
    const svg = '<svg></svg><svg style="max-width: 5px"></svg>';
    const doc = await clip(svg, { fitImages: true });
    expect(doc.querySelector('head style')?.textContent).toContain('max-width: 100%');
    expect(attributes(doc, 'svg', 'style')).toEqual(['max-width: 100px;', 'max-width: 5px']);
    expect((await clip(svg)).querySelector('style')).toBeNull();
  });

  it('limits a drawing only to the width of the page', async () => {
    const icon = '<svg width="24" height="24" viewBox="0 0 24 24"></svg>';
    const drawings =
      '<svg height="497" style="width: 100%; height: auto;" viewBox="0 0 575 497"></svg>' +
      '<svg width="900" height="400"><svg width="20"></svg></svg>' +
      '<figure><svg viewBox="0 0 600 400"></svg></figure>' +
      `<svg width="900" style="max-width: 700px"></svg><svg width="900" style="content:'unclosed"></svg>`;
    const doc = await clip(icon + drawings, { fitImages: true, content: 'full' });
    expect(attributes(doc, 'svg', 'style')).toEqual([
      'max-width: 100px;',
      'max-width: 100%; width: 100%; height: auto;',
      'max-width: 100%;',
      null, // part of the one around it
      'max-width: 100%;',
      'max-width: 700px',
      "max-width: 100%; content:'unclosed",
    ]);
  });

  // Setting a style property would rewrite the attribute and decode the escapes,
  // bringing back text that sanitizing removes on purpose.
  it('does not rewrite the style of an SVG', async () => {
    const style = "content:'\\3c/style\\3e\\3cimg src=x onerror=a()\\3e'";
    const styles = [style, 'fill: red', 'fill: red;', "content:'unclosed", 'max-width: 5px'];
    const html = styles.map((value) => `<svg style="${value}"></svg>`).join('');
    const doc = await clip(html, { fitImages: true });
    expect(attributes(doc, 'svg', 'style')).toEqual([
      ...styles.slice(0, -1).map((value) => `max-width: 100px; ${value}`),
      'max-width: 5px',
    ]);
    expect(Array.from(doc.querySelectorAll('svg'), (svg) => svg.style.maxWidth)).toEqual([
      ...Array(4).fill('100px'),
      '5px',
    ]);
  });

  it('adds metadata', async () => {
    const result = await toHtml(
      page('<meta charset="latin1"><p>x</p>'),
      options({ screenshot: SCREENSHOT, keepHead: true }),
    );
    expect(result.startsWith('<!DOCTYPE html>\n<html>')).toBe(true);
    const doc = parse(result);
    expect({ ...doc.body.dataset }).toEqual({
      createdwith: 'Test',
      sourceurl: 'https://e.com/a/b.html',
      scrappedon: '2026-01-02T03:04:05.000Z',
      screenshot: SCREENSHOT,
    });
    expect(attributes(doc, 'meta', 'charset')).toEqual(['utf-8']);
    expect((await clip('<p>x</p>')).body.hasAttribute('data-screenshot')).toBe(false);
  });

  describe('keeps the text direction and the language', () => {
    const PICKED = '<p>picked</p>';
    const languageOf = async (html: string, more: Partial<ClipOptions> = {}, source: Partial<PageSource> = {}) => {
      const { documentElement: root } = await clip(html, more, source);
      return [root.getAttribute('dir'), root.getAttribute('lang')];
    };

    it.each([
      ['<html dir="rtl" lang="ar"><body>x', ['rtl', 'ar']],
      ['<html><body dir="rtl" lang="he">x', ['rtl', 'he']],
      ['<html dir="rtl" lang="ar"><body dir="ltr" lang="en">x', ['rtl', 'ar']],
      ['<html dir="sideways"><body dir="rtl">x', ['rtl', null]],
      ['<html dir="AUTO" lang="zh-Hant-TW"><body>x', ['AUTO', 'zh-Hant-TW']],
      ['<html lang="x-klingon"><body>x', [null, 'x-klingon']],
      ['<html dir="" lang=""><body>x', [null, null]],
      ['<html dir="rtl;" lang="en_US"><body>x', [null, null]],
      ['<html lang="en&quot;&gt;&lt;img src=x&gt;"><body>x', [null, null]],
      ['<p dir="rtl" lang="ar">x</p>', [null, null]],
    ])('of %s', async (html, expected) => {
      for (const keepHead of [true, false]) expect(await languageOf(html, { keepHead })).toEqual(expected);
    });

    it('also of an article', async () => {
      expect(await languageOf(`<html dir="rtl" lang="fa"><body>${article}`)).toEqual(['rtl', 'fa']);
    });

    it('of the place where something was selected', async () => {
      const html = '<html dir="rtl" lang="ar"><body>x';
      const selected = { selectionHtml: PICKED, selectionDir: 'ltr', selectionLang: 'en' };
      expect(await languageOf(html, {}, selected)).toEqual(['ltr', 'en']);
      expect(await languageOf(html, { content: 'full' }, selected)).toEqual(['rtl', 'ar']);
      // As in a frame that says nothing about it: the page around it has no say.
      const unknown = { selectionHtml: PICKED, selectionDir: '', selectionLang: '' };
      for (const keepHead of [true, false])
        expect(await languageOf(html, { keepHead }, unknown)).toEqual([null, null]);
      expect(await languageOf(html, {}, { selectionHtml: PICKED })).toEqual(['rtl', 'ar']);
    });

    it('and not another one between that and the selection', async () => {
      const html = '<html><body dir="rtl" lang="ar" class="a">x';
      const selected = { selectionHtml: PICKED, selectionDir: 'ltr', selectionLang: '' };
      const { documentElement: root, body } = await clip(html, { keepHead: true }, selected);
      expect([root.getAttribute('dir'), root.getAttribute('lang')]).toEqual(['ltr', null]);
      expect([body.getAttribute('dir'), body.getAttribute('lang')]).toEqual([null, null]);
      expect(body.className).toBe('a');
      const whole = await clip(html, { keepHead: true, content: 'full' }, selected);
      expect([whole.body.dir, whole.body.lang]).toEqual(['rtl', 'ar']);
    });
  });

  it('escapes the article title', async () => {
    const result = await toHtml(page(article, { title: '<b>&' }), options());
    expect(result).toContain('<h1>&lt;b&gt;&amp;</h1>');
    expect(result).not.toContain('Menu');
  });

  it('lets the selection win in auto', async () => {
    const source = page(article, { selectionHtml: '<p>picked</p>', title: 'T' });
    const doc = parse(await toHtml(source, options()));
    expect(doc.body.innerHTML).toBe('<p>picked</p>');
    const full = await toHtml(source, options({ content: 'full' }));
    expect(full).toContain('Menu');
  });

  it('uses the full page when simplified finds no article', async () => {
    const doc = await clip('<nav>Menu</nav><p>short</p>', { content: 'simplified' });
    expect(doc.body.textContent).toBe('Menushort');
  });
});
