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
import {
  buildFileName,
  injectFrontMatter,
  inspectPage,
  toHtml,
  toHtmlBookmark,
  toMarkdown,
  withoutLogin,
} from '../src';
import { removeLogins } from '../src/logins';
import type { ClipOptions, PageSource } from '../src';

const LOGIN = 'anna:pa55wort';
const URL_WITH_LOGIN = `http://${LOGIN}@192.168.1.10/docs/report`;
const URL_WITHOUT = 'http://192.168.1.10/docs/report';
/** An address that the page wrote itself. */
const OTHER = `https://${LOGIN}@e.com`;

const options = (more: Partial<ClipOptions> = {}): ClipOptions => ({
  fetchImage: async () => null,
  content: 'full',
  createdWith: 'Test',
  clippedAt: 'TIME',
  frontMatter: true,
  ...more,
});
const page = (html: string, more: Partial<PageSource> = {}): PageSource => ({
  html,
  url: URL_WITH_LOGIN,
  title: 'A page',
  ...more,
});
const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html');
const savedBody = async (html: string, more: Partial<ClipOptions> = {}) =>
  parse(await toHtml(page(html), options(more))).body;
/** The drawings in a Markdown file, as the text of their files. */
const drawingsOf = (markdown: string) =>
  Array.from(markdown.matchAll(/data:image\/svg\+xml;base64,([^)\s]+)/g), ([, data]) => atob(data!));

const paragraph = `<p>${'Readable words, with commas, in a long sentence. '.repeat(12)}</p>`;
const drawing = `<svg width="600" height="400" viewBox="0 0 600 400" fill="url(${OTHER}/paint.svg#a)">
  <style>@import "${OTHER}/a.css"; rect { fill: url(${OTHER}/b.svg#b) }</style>
  <a href="${OTHER}/svg-link"><text>2026</text></a>
  <a xlink:href="${OTHER}/svg-xlink"><text>2027</text></a>
  <image href="${OTHER}/svg.png"></image><image xlink:href="${OTHER}/svg-x.png"></image>
</svg>`;

describe('withoutLogin', () => {
  it.each([
    [URL_WITH_LOGIN, URL_WITHOUT],
    ['https://anna@e.com', 'https://e.com'],
    ['https://:pa55wort@e.com/', 'https://e.com/'],
    ['ftp://anna:pa55wort@e.com:21/a b?c#d', 'ftp://e.com:21/a b?c#d'],
    ['HTTP://anna:p%40@E.com/%7Eanna/@anna', 'HTTP://E.com/%7Eanna/@anna'],
    ['http://anna:p@ss@e.com?mail=a@b.c', 'http://e.com?mail=a@b.c'],
    // As browsers read them
    [' http:\\\\anna:pa55wort@e.com\\a', ' http:\\\\e.com\\a'],
    ['http:anna:pa55wort@e.com/', 'http:e.com/'],
    ['ht\ntp:/\t/anna:pa55\nwort@e.com/', 'http://e.com/'],
    ['http://anna:pa55 wort@e.com/', 'http://e.com/'],
    ['\u0001http://anna:pa55wort@e.com/', '\u0001http://e.com/'],
    ['//anna:pa55wort@e.com/a', '//e.com/a'],
  ])('%j becomes %j', (address, expected) => {
    expect(withoutLogin(address)).toBe(expected);
  });

  it.each([
    'mailto:anna@example.com',
    'https://example.com/@anna',
    'https://example.com/a\n/@anna',
    'https://example.com?mail=anna@example.com',
    'https://example.com#anna@example.com',
    'HTTPS://Example.com:443/%7eanna/../b c',
    'https://web.archive.org/web/http://anna:x@e.com/',
    'https://e.com/?token=abc&next=//anna:x@e.com',
    'sftp://anna:x@e.com/',
    'file:///Users/anna@home/a.html',
    'data:text/plain,http://anna:x@e.com',
    'anna@example.com',
    '/@anna',
    '',
  ])('%j stays', (address) => {
    expect(withoutLogin(address)).toBe(address);
  });

  it('reads hostile text quickly', () => {
    const start = performance.now();
    for (const text of ['/', 'http:', ' ', 'http://a:'])
      withoutLogin(`${text.repeat(200_000)}?@`);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('removeLogins', () => {
  const clean = (value: string, name = 'data-x', protocol = 'http:') => {
    const element = document.createElement('div');
    element.setAttribute(name, value);
    const root = document.createElement('div');
    root.append(element);
    removeLogins(root, protocol);
    return element.getAttribute(name);
  };

  it.each([
    // One address
    ["http://n:pa(55)'wort@h/x", 'http://h/x'],
    ['http://n:p"w@h/x', 'http://h/x'],
    ['http://n:p w@h/x', 'http://h/x'],
    ['http://n:p,w;x|y<z@h/x', 'http://h/x'],
    ['http:n:p@h/x', 'http:h/x'],
    ['ht\ttp://n:p@h/x', 'http://h/x'],
    ['http:\\\\n:p@h/x', 'http:\\\\h/x'],
    ["//n:pa(55)'wort@h/x", '//h/x'],
    ['https://n@h', 'https://h'],
    // Several ones
    ["http://n:pa(55)'wort@h/a 1x, http://n:pa(55)'wort@h/b 2x", 'http://h/a 1x, http://h/b 2x'],
    ["a.png 1x,http://n:pa(55)'wort@h/b 2x", 'a.png 1x,http://h/b 2x'],
    ['http://n:p@h,a@b.c', 'http://b.c'],
    ['http://n@h,a@b.c', 'http://h,a@b.c'],
    ['http://n:p@h;mailto:a@b.c', 'http://h;mailto:a@b.c'],
    // In other text
    ['url(http://n:pa(55)w@h/x) red', 'url(http://h/x) red'],
    ["url('http://n:pa(5'5)w@h/x') red", "url('http://h/x') red"],
    ['url(http://n@h/x)', 'url(http://h/x)'],
    ['url=http://n:p@h', 'url=http://h'],
    ['[http://n:p@h/a]', '[http://h/a]'],
    ['a;http://n:p@h', 'a;http://h'],
    ['a|ftp://n:p@h', 'a|ftp://h'],
    ...['', ' ', '"', "'", '(', ',', ';', '=', '[', '|', '>'].map((before) => [
      `${before}//n:p@h/x`,
      `${before}//h/x`,
    ]),
    ['<a href=http://n:p@h>x</a>', '<a href=http://h>x</a>'],
    ['{"a":"http:\\/\\/n:p@h"}', '{"a":"http:\\/\\/h"}'],
    ['{"a":"\\/\\/n:p@h"}', '{"a":"\\/\\/h"}'],
    ['{\\"a\\":\\"http:\\\\\\/\\\\\\/n:p@h\\"}', '{\\"a\\":\\"http:\\\\\\/\\\\\\/h\\"}'],
    ['{"a":"b http://n:p(w\'@h","m":"a@b.c"}', '{"a":"b http://h","m":"a@b.c"}'],
  ])('makes %j into %j', (value, expected) => {
    expect(clean(value)).toBe(expected);
  });

  it.each([
    // Mail addresses
    ...[',', ';', '|', '<br>', ' ', '\n', ', '].map((between) => `http://h${between}a@b.c`),
    'http://h;mailto:a@b.c',
    'https://h Write to: a@b.c',
    'http://localhost:3000 a@b.c',
    '"http://h","a@b.c"',
    '{"text":"see http://h","mail":"a@b.c"}',
    '{"text":"see http://h:80","mail":"a@b.c"}',
    '["http://h:80","a@b.c"]',
    "{'text':'http://h','mail':'x:a@b.c'}",
    "['http://h:80','a@b.c']",
    // Styles
    "url(http://h);content:'@'",
    "url(http://h:80);content:'@'",
    'url(http://h:80),url(a@2x.png)',
    // Patterns
    '{"pattern":"\\\\w+@\\\\w+"}',
    '\\\\w+@\\\\w+',
    '//\\w+@x',
    '^http:\\/\\/\\w+@\\w+$',
    '//div[@class="x"]',
    '{"path":"//a[contains(@href, \'x\')]"}',
    // Others
    'http:page@2x.html',
    '..//logo@2x.png',
    'https://c.de/i-//logo@2x.png',
    'url(data:font/woff2;base64,AAA+//BBBB==)}@media print{',
    'https://example.com/@anna 1x, https://example.com/b@2x.png 2x',
    'sftp://n:p@h',
    'a://n@h',
  ])('leaves %j as it is', (value) => {
    expect(clean(value)).toBe(value);
  });

  it.each(['usemap', 'aria-details', 'aria-label', 'style'])('looks at %s as well', (name) => {
    expect(clean('http://n:p@h/#m', name)).toBe('http://h/#m');
  });

  it('knows a relative address with the protocol of the page', () => {
    for (const name of ['href', 'action', 'data-src']) {
      expect(clean('http:page@2x.html', name)).toBe('http:page@2x.html');
      expect(clean('http:n:p@h', name)).toBe('http:h');
      expect(clean('http:n@h', name, 'https:')).toBe('http:h');
    }
  });

  it.each([
    'http://', 'http:', '//', '\\', '\\/', ',//', "'http://a", '"//', '(http://', '(//a,', "(//a'",
    'http://a:', 'http://a@', ' http://a:1', 'mailto:', 'http://mailto:a', '\t', 'http:\\/',
  ])('reads many %j quickly', (text) => {
    const start = performance.now();
    for (const end of ['', '@', '?@']) {
      clean(text.repeat(100_000) + end);
      clean(`http://${text.repeat(100_000)}${end}`);
    }
    // Takes up to about 0.5 s, and longer on a busy computer.
    expect(performance.now() - start).toBeLessThan(2000);
  });
});

describe('the address of the page', () => {
  it('is saved without the login', async () => {
    expect((await savedBody('<p>x</p>')).getAttribute('data-sourceurl')).toBe(URL_WITHOUT);
    expect(await toMarkdown(page('<p>x</p>'), options())).toContain(`url: "${URL_WITHOUT}"\n`);
    expect(injectFrontMatter('x', { url: URL_WITH_LOGIN, date: 'TIME' })).toContain(
      `url: "${URL_WITHOUT}"\n`,
    );
  });

  it.each(['A page', '', ` ${URL_WITH_LOGIN} `])('is so in a bookmark called %j', (title) => {
    const saved = toHtmlBookmark({
      title,
      url: URL_WITH_LOGIN,
      createdWith: 'Test',
      clippedAt: 'TIME',
      screenshot: 'data:image/png;base64,AAAA',
    });
    expect(saved).not.toMatch(/anna|pa55wort/);
    const { body } = parse(saved);
    expect(body.querySelector('h1')!.textContent).toBe(title === 'A page' ? title : URL_WITHOUT);
    expect(body.querySelector('p')!.textContent).toBe(URL_WITHOUT);
    expect(body.querySelector('a')!.getAttribute('href')).toBe(URL_WITHOUT);
    expect(body.getAttribute('data-sourceurl')).toBe(URL_WITHOUT);
  });

  it('is so as the title of a page without one, also in names of files', async () => {
    const source = page(`${paragraph.repeat(3)}`, { title: URL_WITH_LOGIN });
    expect(inspectPage(source).title).toBe(URL_WITHOUT);
    expect(await toMarkdown(source, options({ content: 'simplified' }))).toContain(
      `\n# ${URL_WITHOUT}\n`,
    );
    expect(buildFileName({ title: URL_WITH_LOGIN, tags: [], extension: 'html' })).toBe(
      'http---192.168.1.10-docs-report.html',
    );
  });

  it.each([
    'https://example.com is down, says anna@example.com',
    'HTTP: the @ sign',
    'Mail to anna@example.com',
  ])('is not looked for in the title %j', (title) => {
    expect(inspectPage(page('', { title })).title).toBe(title);
    expect(toHtmlBookmark({ title, url: '', createdWith: '', clippedAt: '' })).toContain(title);
  });

  it.each([{ content: 'full' }, { content: 'simplified' }] as const)(
    'is so as the title that is kept with the head, with %j',
    async (more) => {
      const html = `<head><title>${URL_WITH_LOGIN}</title></head><body>${paragraph.repeat(3)}</body>`;
      const source = page(html, { title: undefined });
      const all = options({ keepHead: true, ...more });
      const saved = await toHtml(source, all);
      expect(saved).toContain(`<title>${URL_WITHOUT}</title>`);
      expect(saved).not.toMatch(/anna|pa55/);
      expect(await toMarkdown(source, all)).not.toMatch(/anna|pa55/);
    },
  );

  it('is so as the title of an article', async () => {
    const html = `<body><title>${URL_WITH_LOGIN}</title><article>${paragraph.repeat(3)}</article></body>`;
    expect(inspectPage(page(html)).title).toBe(URL_WITHOUT);
    expect(await toMarkdown(page(html), options({ content: 'simplified' }))).not.toMatch(/anna|pa55/);
  });

  it('gives no tags', () => {
    const html = `<a href="${URL_WITH_LOGIN}">x</a><a href="${OTHER}/tags/books">y</a>`;
    expect(inspectPage(page(html)).tags).toEqual(['books']);
  });
});

describe('addresses in the content', () => {
  const HTML = `
    <a href="other">a</a><a href="${OTHER}/link">b</a><a href="//${LOGIN}@e.com/same">c</a>
    <map><area href="area"></map>
    <img src="a.png" srcset="b.png 1x, ${OTHER}/c.png 2x"><img src="${OTHER}/d.png">
    <picture data-srcset="${OTHER}/e.png 1x,${OTHER}/f.png 2x"><source srcset="${OTHER}/g.png"></picture>
    <div data-src="${OTHER}/h.png" data-json='{"image":"http:\\/\\/${LOGIN}@e.com\\/i.png"}'>x</div>
    <video poster="${OTHER}/j.png" src="k.mp4"><source src="${OTHER}/l.mp4"><track src="m.vtt"></video>
    <audio src="${OTHER}/n.mp3"></audio>
    <form action="${OTHER}/send"><input type="image" src="${OTHER}/o.png"></form>
    <form action="//${LOGIN}@e.com/send"></form>
    <blockquote cite="${OTHER}/quote">q</blockquote>
    <table background="${OTHER}/p.png"><tr><td>x</td></tr></table>
    <p style="background: url(${OTHER}/q.png), url( '${OTHER}/r.png' ), url(&quot;http://anna:pa55'(@e.com/&quot;)">x</p>
    <style>@import '${OTHER}/s.css'; p { background: url("${OTHER}/t.png") }</style>
    <template><a href="${OTHER}/u">x</a><template><img src="${OTHER}/v.png"></template></template>
    ${drawing}`;

  it.each([{ content: 'full' }, { content: 'simplified' }, { keepHead: true }, { embedImages: false }] as const)(
    'have no login in a file with %j',
    async (more) => {
      const source = page(`<head><title>T</title><style>a { cursor: url(${OTHER}/w.cur) }</style></head>
        <body><article>${paragraph.repeat(3)}${HTML}</article></body>`);
      const html = await toHtml(source, options(more));
      expect(html).toContain('http://192.168.1.10/docs/other');
      expect(html).not.toMatch(/anna|pa55/);
      const markdown = await toMarkdown(source, options(more));
      expect(markdown).toContain('](http://192.168.1.10/docs/other)');
      expect(markdown).not.toMatch(/anna|pa55/);
      const [svg] = drawingsOf(markdown);
      for (const name of ['svg-link', 'svg-xlink', 'svg.png', 'svg-x.png', 'paint.svg#a', 'b.svg#b'])
        expect(svg).toContain(`https://e.com/${name}`);
      expect(svg).not.toMatch(/anna|pa55/);
    },
  );

  it('are otherwise the same', async () => {
    const without = (html: string) =>
      html.replaceAll(`${LOGIN}@`, '').replaceAll("anna:pa55'(@", '');
    const url = URL_WITHOUT;
    expect(await toHtml(page(HTML), options())).toBe(
      await toHtml(page(without(HTML), { url }), options()),
    );
  });

  it('have none in a selection, whatever they start from', async () => {
    const selectionHtml = `<a href="a">a</a><img src="b.png">`;
    for (const more of [
      {},
      { baseUrl: `${OTHER}/base/` },
      { baseUrl: 'about:blank', selectionBaseUrl: `${OTHER}/frame/` },
      { baseUrl: 'about:blank' },
    ]) {
      const source = page('<p>x</p>', { selectionHtml, ...more });
      expect(await toHtml(source, options({ content: 'auto' }))).not.toMatch(/anna|pa55/);
      expect(await toMarkdown(source, options({ content: 'auto' }))).not.toMatch(/anna|pa55/);
    }
  });

  it('have none from a <base href>', async () => {
    const source = page(`<head><base href="${OTHER}/base/"></head><a href="a">a</a>`);
    const { body } = parse(await toHtml(source, options()));
    expect(body.querySelector('a')!.getAttribute('href')).toBe('https://e.com/base/a');
  });

  it('are asked for without it to embed an image', async () => {
    const asked: string[] = [];
    const fetchImage = async (address: string) => {
      asked.push(address);
      return 'data:image/png;base64,AAAA';
    };
    const html = `<img src="a.png"><img src="${OTHER}/b.png"><video poster="c.png"></video>`;
    const body = await savedBody(html, { fetchImage });
    expect(asked).toEqual([
      'http://192.168.1.10/docs/a.png',
      'https://e.com/b.png',
      'http://192.168.1.10/docs/c.png',
    ]);
    expect(body.querySelectorAll('[src^="data:"], [poster^="data:"]')).toHaveLength(3);
  });

  it.each([
    '<a href="mailto:anna@example.com">x</a>',
    '<a href="https://example.com/@anna">x</a>',
    '<a href="HTTPS://Example.com:443/a/../%7eb?q=@c&amp;token=abc">x</a>',
    '<a href="https://web.archive.org/web/http://anna:x@e.com/">x</a>',
    '<form action="https://example.com/@anna"></form>',
    '<a href="http:page@2x.html">x</a>',
    `<svg><title>${URL_WITH_LOGIN}</title></svg>`,
    '<img data-src="..//logo@2x.png" src="https://e.com/a.png">',
    '<p>x</p><style>@font-face{src:url(data:font/woff2;base64,AAA+//BBBB==)}@media print{a{color:red}}</style>',
    '<p>x</p><style>a::before { content: "\\\\a@b" }</style>',
    '<p style="background: url(https://example.com/@anna/a.png)">x</p>',
    '<p style="background: url(http://example.com); content: \'@\'">x</p>',
    '<p>x</p><style>@media print { a { color: red } } @import "https://example.com/@a.css";</style>',
    '<div data-names="anna@example.com, ben@example.com">x</div>',
    // Text
    `<p>${URL_WITH_LOGIN}</p>`,
    `<pre><code>git clone ${URL_WITH_LOGIN}</code></pre>`,
    `<img alt="${URL_WITH_LOGIN}" title="${URL_WITH_LOGIN}" src="https://e.com/@a.png">`,
    `<input value="${URL_WITH_LOGIN}" placeholder="${URL_WITH_LOGIN}">`,
  ])('stay as they are: %s', async (html) => {
    expect((await savedBody(html)).innerHTML).toBe(html);
  });

  it('stay as they are in the text of a Markdown file', async () => {
    const html = `<p>${URL_WITH_LOGIN}</p><pre><code>${URL_WITH_LOGIN}</code></pre>`;
    expect(await toMarkdown(page(html), options({ frontMatter: false }))).toBe(
      `${URL_WITH_LOGIN}\n\n\`\`\`\n${URL_WITH_LOGIN}\n\`\`\``,
    );
  });
});
