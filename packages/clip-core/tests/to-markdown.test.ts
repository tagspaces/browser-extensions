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
