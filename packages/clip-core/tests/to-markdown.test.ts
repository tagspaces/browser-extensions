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

  it('escapes text in a <pre> without <code>', async () => {
    expect(await md(`<pre>${tag}</pre>`)).toBe('\\<img src=x onerror=a()>');
    expect(await md('<pre>a\n~~~\nb</pre>')).toBe('a\n\\~~~\nb');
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
});
