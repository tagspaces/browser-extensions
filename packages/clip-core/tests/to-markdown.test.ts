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
import { toMarkdown } from '../src';
import type { ClipOptions, PageSource } from '../src';
import { HOST, legacyOptions, recording, sourceFor } from './structure';

const options: ClipOptions = {
  fetchImage: async () => 'data:image/png;base64,AAAA',
  embedImages: false,
  createdWith: 'Test',
  clippedAt: '2026-01-02T03:04:05.000Z',
};
const page = (html: string, more: Partial<PageSource> = {}): PageSource => ({
  html,
  url: 'https://e.com/a/b.html',
  ...more,
});
const recorded = (name: string) => recording(name).saved('markdown').content;
// The recordings have "TIME" where the time of saving was.
const clipRecorded = (name: string) =>
  toMarkdown(sourceFor(name), { ...legacyOptions('default'), frontMatter: true, clippedAt: 'TIME' });

describe('the recordings', () => {
  it.each(['article', 'non-latin'])('%s matches the recording', async (name) => {
    expect(await clipRecorded(name)).toBe(recorded(name));
  });

  // The old extension left relative links as they were.
  it('plain matches the recording, with an absolute link', async () => {
    expect(await clipRecorded('plain')).toBe(
      recorded('plain').replace('](/three)', `](http://${HOST}/three)`),
    );
  });
});

describe('toMarkdown', () => {
  it('converts the selection', async () => {
    const source = page('<p>The whole page</p>', { selectionHtml: '<p>Only <b>this</b></p>' });
    const markdown = await toMarkdown(source, options);
    expect(markdown).toContain('Only **this**');
    expect(markdown).not.toContain('whole page');
  });

  it('embeds images', async () => {
    const source = page('<img src="i.png" alt="A">');
    expect(await toMarkdown(source, { ...options, embedImages: true })).toContain(
      '![A](data:image/png;base64,',
    );
    expect(await toMarkdown(source, options)).toBe('![A](https://e.com/a/i.png)');
  });

  it('adds front matter only when asked to', async () => {
    expect(await toMarkdown(page('<p>x</p>'), options)).toBe('x');
    expect(await toMarkdown(page('<p>x</p>'), { ...options, frontMatter: false })).toBe('x');
    expect(await toMarkdown(page('<p>x</p>'), { ...options, frontMatter: true })).toBe(
      '---\nurl: "https://e.com/a/b.html"\ndate: "2026-01-02T03:04:05.000Z"\n---\n\nx',
    );
    expect(
      await toMarkdown(page('<p>x</p>'), { ...options, frontMatter: true, tags: ['a', 'b'] }),
    ).toContain('tags:\n  - "a"\n  - "b"');
  });

  it('writes fenced code blocks', async () => {
    expect(await toMarkdown(page('<pre><code>a = 1</code></pre>'), options)).toBe(
      '```\na = 1\n```',
    );
  });

  it('leaves out scripts and style rules', async () => {
    const html =
      '<head><style>h { }</style></head><body><p onclick="a()">x <a href="javascript:a()">j</a></p>' +
      '<style>p { color: red }</style><svg><style>.s { }</style></svg><script>a()</script></body>';
    for (const keepHead of [true, false])
      expect(await toMarkdown(page(html), { ...options, content: 'full', keepHead })).toBe('x j');
  });
});

// Checked once against CommonMark renderers that let HTML through: none of these
// outputs adds an element the page does not have.
describe('page text in Markdown', () => {
  const md = (html: string) => toMarkdown(page(html), { ...options, content: 'full' });
  const tag = '&lt;img src=x onerror=a()&gt;';
  const raw = '<img src=x onerror=a()>';

  it.each(['<img src=x>', '</p>', '<!-- c -->', '<!DOCTYPE x>', '<?x?>', '<https://e.com>', '<1@e.com>'])(
    'escapes %s',
    async (text) => {
      const html = `<p>a ${text.replace(/</g, '&lt;')}</p>`;
      expect(await md(html)).toBe(`a \\${text}`);
    },
  );

  it('leaves a "<" that starts nothing', async () => {
    expect(await md('<p>1 &lt; 2 &lt;= 3 &lt;3 R&amp;D &amp; co</p>')).toBe('1 < 2 <= 3 <3 R&D & co');
  });

  it('escapes a "<" or "&" that ends an element', async () => {
    expect(await md('<p><span>&lt;</span>img src=x&gt;</p>')).toBe('\\<img src=x>');
    expect(await md('<p><span>&amp;</span>lt;</p>')).toBe('\\&lt;');
  });

  it('escapes what would be read as an entity', async () => {
    expect(await md('<p>&amp;lt;b&amp;gt; &amp;#60; &amp;#x3c;</p>')).toBe(
      '\\&lt;b\\&gt; \\&#60; \\&#x3c;',
    );
  });

  it('fences a <pre> without <code>, line breaks included', async () => {
    expect(await md(`<pre>${tag}</pre>`)).toBe(`\`\`\`\n${raw}\n\`\`\``);
    expect(
      await md('<pre class="language-js"><span>a</span> = 1<br>  &amp;amp;\n</pre>'),
    ).toBe('```js\na = 1\n  &amp;\n```');
  });

  it.each([
    '<a href="/x">a</a>',
    '<img src="i.png">',
    '<p>a</p>',
    '<div>a</div>',
    '<pre>a</pre>',
    '<ul><li>a</li></ul>',
    '<table><tr><td>a</td></tr></table>',
  ])('escapes a <pre> that holds %s', async (inside) => {
    expect(await md(`<pre>${inside}\n${tag}\n~~~</pre>`)).toContain(
      '\\<img src=x onerror=a()>\n\\~~~',
    );
  });

  it('leaves code as it is', async () => {
    expect(await md(`<p><code>&lt;b&gt; &amp;amp;</code></p>`)).toBe('`<b> &amp;`');
    expect(await md(`<pre><code>${tag} &amp;amp;</code></pre>`)).toBe(`\`\`\`\n${raw} &amp;\n\`\`\``);
  });

  it('escapes alt and title', async () => {
    const escaped = '\\<img src=x onerror=a()>';
    expect(await md(`<img src="i.png" alt="]${tag}" title="\\&quot;)${tag}">`)).toBe(
      `![\\]${escaped}](https://e.com/a/i.png "\\\\\\")${escaped}")`,
    );
    expect(await md(`<a href="/x" title="\`\\&quot;)${tag}">l</a>`)).toBe(
      `[l](https://e.com/x "\\\`\\\\\\")${escaped}")`,
    );
    expect(await md('<img src="i.png" alt="a&#13;&#13;b" title="c\n\nd">')).toBe(
      '![a b](https://e.com/a/i.png "c d")',
    );
  });

  it('encodes what could end a link address', async () => {
    expect(await md('<a href="https://e.com/a b\\&lt;i&gt;`(&#10;&amp;lt;">l</a>')).toBe(
      '[l](https://e.com/a%20b%5C%3Ci%3E%60\\(%0A\\&lt;)',
    );
  });

  // A run of backticks in the code must not close the block or the span.
  it('keeps code closed', async () => {
    expect(await md(`<pre><code>  \`\`\`\n${tag}</code></pre>`)).toBe(
      `\`\`\`\`\n  \`\`\`\n${raw}\n\`\`\`\``,
    );
    expect(await md(`<pre><code class="language-\`x">${tag}</code></pre>`)).toBe(
      `\`\`\`\n${raw}\n\`\`\``,
    );
    expect(await md(`<ul><li><pre><code>a&#13;${tag}</code></pre></li></ul>`)).toBe(
      `*   \`\`\`\n    a\n    ${raw}\n    \`\`\``,
    );
    expect(await md(`<p><code>p</code><code>q\`${tag}</code></p>`)).toBe(
      `\`p\` \`\`q\`${raw}\`\``,
    );
  });

  // Markdown would take these lists for more text of the item above, code and all.
  it('keeps code in lists with unusual numbers', async () => {
    expect(await md('<ul><li>a<ol start="2"><li><pre><code>b</code></pre></li></ol></li></ul>')).toBe(
      '*   a\n    \n    2.  ```\n        b\n        ```',
    );
    expect(await md('<ol start="x"><li>a</li></ol>')).toBe('1.  a');
  });

  it.each(['a href="/x"', 'span', 'b', 'details', 'x-box'])(
    'keeps a code block inside <%s> on lines of its own',
    async (name) => {
      const end = name.split(' ')[0];
      expect(await md(`x<${name}><pre><code>${tag}\n</code></pre></${end}>`)).toBe(
        `x\n\n\`\`\`\n${raw}\n\`\`\``,
      );
    },
  );

  it('keeps a <pre> inside <code> in the code span', async () => {
    expect(await md('<div><code><span><pre>a</pre></span></code></div>')).toMatch(/^` +``` a ``` +`$/);
  });

  // A row like "|-" would turn the lines around it into a table, cutting code spans.
  it('keeps text from starting a table', async () => {
    const source = `<p>a|b<br>:-|-<br><code>x|${tag}</code></p>`;
    expect(await md(source)).toBe(`a|b  \n:\\-|-  \n\`x|${raw}\``);
    expect(await md('<p>a|b<br><span>|</span><span>-</span></p>')).toBe('a|b  \n|\\-');
  });

  it.each([
    ['<ul>x<li><pre><code>a</code></pre></li></ul>', 'x\n\n*   ```\n    a\n    ```'],
    ['<div>x<li><pre><code>a</code></pre></li></div>', 'x\n\n*   ```\n    a\n    ```'],
    ['<ul><b>x</b> <li>a</li></ul>', '**x**\n\n*   a'],
  ])('starts a list item on a line of its own: %s', async (html, markdown) => {
    expect(await md(html)).toBe(markdown);
  });

  it('keeps the items of a list together', async () => {
    expect(await md('<ul>\n <li>a</li>\n <li>b</li>\n</ul>')).toBe('*   a\n*   b');
  });

  it('takes any number of backtick runs', async () => {
    const code = '`a'.repeat(150_000);
    expect(await md(`<pre><code>${code}</code></pre>`)).toBe(`\`\`\`\n${code}\n\`\`\``);
  });

  it('does not let a "!" turn a link into an image', async () => {
    expect(await md('<p>New!<a href="/x">click</a></p>')).toBe('New\\![click](https://e.com/x)');
    expect(await md('<p><b>!</b><a href="/x">l</a> !<span></span><a href="/x">m</a></p>')).toBe(
      '**!**[l](https://e.com/x) \\![m](https://e.com/x)',
    );
    expect(await md('<p><code>a!</code><a href="/x">l</a></p>')).toBe('`a!`[l](https://e.com/x)');
  });

  it('escapes autolinks and entities that are split between elements', async () => {
    expect(await md('<p>&lt;1<span>@e.com&gt;</span></p>')).toBe('\\<1@e.com>');
    expect(await md('<p>&amp;l<span>t;</span></p>')).toBe('\\&lt;');
    expect(await md('<p>&amp;#<span>60;</span></p>')).toBe('\\&#60;');
  });

  it('turns line and paragraph separators in a code span into spaces', async () => {
    expect(await md('<p><code>a&#8232;b&#8233;c</code></p>')).toBe('`a b c`');
  });
});

it('has the images of an article with their captions in place', async () => {
  const text = (name: string) => `<p>${name} ${'some words, and some more of them. '.repeat(10)}</p>`;
  const figure = '<figure><img src="i.png" alt="A"><figcaption>Caption</figcaption></figure>';
  const html = `<div>${text('One')}${text('Two')}<div class="x_media-column">${figure}</div>${text('Three')}</div>`;
  const markdown = await toMarkdown(page(html), { ...options, content: 'simplified' });
  expect(markdown).toMatch(
    /Two some[^\n]*\n\n!\[A\]\(https:\/\/e\.com\/a\/i\.png\)\n\nCaption\n\nThree/,
  );
});

describe('drawings in Markdown', () => {
  const md = (html: string) => toMarkdown(page(html), { ...options, content: 'full' });
  const chart = (attributes = 'width="600" height="400"', inside = '<path d="M0 0"></path>') =>
    `<svg ${attributes}>${inside}</svg>`;
  const IMAGE = /!\[((?:\\.|[^\]\\])*)\]\(data:image\/svg\+xml;base64,([\w+/=]+)\)/g;
  /** The Markdown with short names for the images, and the images as XML documents. */
  const read = async (html: string) => {
    const files: Element[] = [];
    const markdown = (await md(html)).replace(IMAGE, (_all, alt: string, data: string) => {
      const doc = new DOMParser().parseFromString(
        Buffer.from(data, 'base64').toString('utf8'),
        'image/svg+xml',
      );
      expect(doc.querySelector('parsererror')).toBeNull();
      files.push(doc.documentElement);
      return `{${alt}}`;
    });
    return { markdown, files };
  };
  const sizeOf = async (html: string) => {
    const [svg] = (await read(html)).files;
    return ['width', 'height'].map((name) => svg!.getAttribute(name));
  };

  it('are images that work as files', async () => {
    const text = 'Größe 📈 <&>';
    const inside = `<text x="1">${text.replace('&', '&amp;').replace('<', '&lt;')}</text>`;
    const { markdown, files } = await read(`<p>a</p>${chart('width="600" height="400" viewBox="0 0 6 4"', inside)}<p>b</p>`);
    expect(markdown).toBe('a\n\n{}\n\nb');
    const [svg] = files;
    expect(svg!.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(svg!.localName).toBe('svg');
    expect(svg!.getAttribute('viewBox')).toBe('0 0 6 4');
    expect(svg!.querySelector('text')!.textContent).toBe(text);
  });

  it('have a size', async () => {
    expect(await sizeOf(chart())).toEqual(['600', '400']);
    expect(await sizeOf(`<figure>${chart('viewBox="0 0 640 480"')}</figure>`)).toEqual(['640', '480']);
    // One direction only: the other one follows from the viewBox.
    const fluid = chart('height="200" style="width: 100%; height: auto; fill: red" viewBox="0 0 800 400"');
    expect(await sizeOf(fluid)).toEqual(['400', '200']);
    const [svg] = (await read(fluid)).files;
    // These would count more than the attributes.
    expect(svg!.getAttribute('style')).toMatch(/^fill: red;?$/);
    expect(await sizeOf(chart('width="600"'))).toEqual(['600', '150']);
  });

  it('have a description', async () => {
    const alt = async (attributes: string, inside = '<g></g>') =>
      (await read(chart(`width="600" ${attributes}`, inside))).markdown;
    const title = '<title>From\n the title</title>';
    expect(await alt('aria-label="From the label"', title)).toBe('{From the label}');
    expect(await alt('', title)).toBe('{From the title}');
    expect(await alt('', `<g>${title}</g>`)).toBe('{}');
    expect(await alt('aria-label="a] &lt;img src=x&gt;"')).toBe('{a\\] \\<img src=x>}');
  });

  it('are on lines of their own unless they are part of a line', async () => {
    const svg = chart();
    const text = async (html: string) => (await read(html)).markdown;
    expect(await text(`<div>${svg} ${svg}</div>`)).toBe('{}\n\n{}');
    expect(await text(`<x-chart>${svg}</x-chart><div>a</div>`)).toBe('{}\n\na');
    expect(await text(`<p>a ${svg} b</p>`)).toBe('a {} b');
    expect(await text(`<p><b>a</b>${svg}</p>`)).toBe('**a**{}');
    expect(await text(`<p>a</p><a href="/x">${svg}</a><p>b</p>`)).toBe('a\n\n[{}](https://e.com/x)\n\nb');
    expect(await text(`<h2>${svg}</h2>`)).toBe('## {}');
    expect(await text(`<pre class="mermaid">${svg}</pre>`)).toBe('{}');
  });

  it('leave out icons and what is empty', async () => {
    const icon = '<svg width="24" height="24" viewBox="0 0 512 512"><path></path></svg>';
    expect(await md(`<p>a ${icon}</p><button>${chart()}</button>`)).toBe('a');
    // Nothing is drawn in it.
    expect(await md('<p>a</p><svg width="900" height="300"></svg>')).toBe('a');
  });

  it('hold only what is sanitized and valid in XML', async () => {
    const inside =
      '<script>a()</script><g onclick="a()"><text>a&#1;&#xFFFE;b</text></g><a href="javascript:a()"></a>' +
      '<foreignObject><img src=x onerror="a()"></foreignObject><style>.a > .b { fill: red }</style>';
    const [svg] = (await read(chart('width="600" onload="a()"', inside))).files;
    expect(svg!.outerHTML).not.toContain('a()');
    expect(svg!.querySelector('text')!.textContent).toBe('ab');
    expect(svg!.querySelector('style')!.textContent).toBe('.a > .b { fill: red }');
  });

  it('are in a simplified page, too', async () => {
    const text = `<p>${'Some words, and some more of them. '.repeat(10)}</p>`.repeat(4);
    const source = page(`<article>${text}<figure>${chart()}</figure>${text}</article>`);
    const markdown = await toMarkdown(source, { ...options, content: 'simplified' });
    expect(markdown).toMatch(/\n\n!\[\]\(data:image\/svg\+xml;base64,[\w+/=]+\)\n\n/);
  });
});
