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

// Stands in for another TagSpaces app: only the public exports, only downloaded HTML.
import { describe, expect, it, vi } from 'vitest';
import { inspectPage, NoContentError, parseTags, toHtml, toMarkdown } from '../src';
import type { ClipOptions, PageSource } from '../src';

const paragraph = `<p>${'Readable words, with commas, in a long sentence. '.repeat(12)}</p>`;
const downloaded = `<!DOCTYPE html>
<html>
  <head><title>Downloaded page</title><style>p { color: red }</style></head>
  <body>
    <nav><a href="/">Menu</a></nav>
    <article>
      <h2>A part</h2>${paragraph}${paragraph}${paragraph}
      <p style="margin: 0"><a href="next.html">Next</a></p>
      <img src="/i.png" alt="A">
    </article>
  </body>
</html>`;
const PNG = 'data:image/png;base64,AAAA';
const source: PageSource = { html: downloaded, url: 'https://e.com/a/page.html' };

// What the app always passes, plus the two values it gets from its caller.
const appOptions = (more: Partial<ClipOptions> = {}): ClipOptions => ({
  fetchImage: async () => PNG,
  keepHead: true,
  maxInlineImages: 200,
  createdWith: 'TagSpaces',
  clippedAt: '2026-01-02T03:04:05.000Z',
  frontMatter: true,
  ...more,
});
const html = async (more: Partial<ClipOptions> = {}) =>
  new DOMParser().parseFromString(await toHtml(source, appOptions(more)), 'text/html');
const markdown = (more: Partial<ClipOptions> = {}) => toMarkdown(source, appOptions(more));

describe('use outside the extension', () => {
  it('has no extension API', () => {
    expect('browser' in globalThis || 'chrome' in globalThis).toBe(false);
  });

  it('takes the title from the downloaded page', async () => {
    expect(inspectPage(source).title).toBe('Downloaded page');
    expect((await html()).title).toBe('Downloaded page');
    expect(await markdown({ content: 'simplified' })).toContain('\n\n# Downloaded page\n\n');
  });

  it('records the source address and time', async () => {
    const { body } = await html();
    expect(body.getAttribute('data-sourceurl')).toBe(source.url);
    expect(body.getAttribute('data-scrappedon')).toBe('2026-01-02T03:04:05.000Z');
    expect(body.getAttribute('data-createdwith')).toBe('TagSpaces');
    expect(await markdown()).toMatch(
      /^---\nurl: "https:\/\/e\.com\/a\/page\.html"\ndate: "2026-01-02T03:04:05\.000Z"\n---\n\n/,
    );
  });

  it('resolves addresses against the source address', async () => {
    expect((await html()).querySelector('article a')!.getAttribute('href')).toBe(
      'https://e.com/a/next.html',
    );
    expect(await markdown()).toContain('[Next](https://e.com/a/next.html)');
  });

  it('extracts the article or keeps the full page', async () => {
    expect((await html({ content: 'simplified' })).querySelector('nav')).toBeNull();
    expect(await markdown({ content: 'simplified' })).not.toContain('Menu');
    expect((await html({ content: 'full' })).querySelector('nav')).not.toBeNull();
    expect(await markdown({ content: 'full' })).toContain('[Menu](https://e.com/)');
  });

  it('embeds images or leaves their addresses', async () => {
    const fetchImage = vi.fn(async () => PNG);
    expect((await html({ fetchImage })).querySelector('img')!.getAttribute('src')).toBe(PNG);
    expect(await markdown({ fetchImage })).toContain(`![A](${PNG})`);
    expect(fetchImage).toHaveBeenCalledWith('https://e.com/i.png');

    fetchImage.mockClear();
    const off = { fetchImage, embedImages: false };
    expect((await html(off)).querySelector('img')!.getAttribute('src')).toBe('https://e.com/i.png');
    expect(await markdown(off)).toContain('![A](https://e.com/i.png)');
    expect(fetchImage).not.toHaveBeenCalled();
  });

  it('embeds no more images than allowed', async () => {
    const fetchImage = vi.fn(async () => PNG);
    const many = { ...source, html: '<img src="i.png">'.repeat(201) };
    await toHtml(many, appOptions({ fetchImage }));
    expect(fetchImage).toHaveBeenCalledTimes(200);
  });

  it('writes the tags, which the app has as one string', async () => {
    expect(await markdown({ tags: parseTags('web, to read') })).toContain(
      'tags:\n  - "web"\n  - "to read"\n---',
    );
  });

  it('removes styles only when asked to', async () => {
    const kept = await html({ content: 'full' });
    expect(kept.querySelector('style')!.textContent).toContain('color: red');
    expect(kept.querySelector('[style]')).not.toBeNull();

    const stripped = await html({ content: 'full', stripStyles: true });
    expect(stripped.querySelector('style, [style]')).toBeNull();
    expect(await markdown({ content: 'full', stripStyles: true })).not.toContain('color: red');
  });
});

describe('a page that must have content', () => {
  const convert = (as: typeof toHtml, html: string, more: Partial<PageSource> = {}) =>
    as({ html, url: 'https://e.com/', ...more }, appOptions({ mustHaveContent: true, tags: ['a'] }));

  it.each([
    ['nothing', ''],
    ['white space', '<title>Title</title><div> \n&nbsp;</div>'],
    ['a frame', '<title>Title</title><iframe src="https://f.com/"></iframe>'],
    ['frames', '<frameset><frame src="https://f.com/"></frameset>'],
    ['a shadow tree', '<my-page><template shadowrootmode="open"><p>Text</p></template></my-page>'],
    ['scripts and styles', '<script>1</script><style>p {}</style><noscript></noscript>'],
  ])('fails with only %s in it', async (_what, html) => {
    for (const as of [toHtml, toMarkdown]) {
      await expect(convert(as, html)).rejects.toBeInstanceOf(NoContentError);
      // It is for the caller to decide.
      expect(await as({ html, url: 'https://e.com/' }, appOptions())).not.toBe('');
    }
  });

  it('may have only pictures', async () => {
    expect(await convert(toHtml, '<img src="a.png">')).toContain('<img src="data:');
    expect(await convert(toMarkdown, '<img src="a.png">')).toContain('![](data:');
    for (const html of ['<svg></svg>', '<video src="a"></video>', '<audio src="a"></audio>'])
      expect(await convert(toHtml, html)).toContain(html.slice(0, 4));
    const picked = { selectionHtml: '<p><img src="a.png"></p>' };
    for (const as of [toHtml, toMarkdown])
      expect(await convert(as, '<p>Around</p>', picked)).toContain('data:image/png');
  });

  it('is about the part that is wanted', async () => {
    const around = '<p>Around</p>';
    for (const as of [toHtml, toMarkdown])
      await expect(convert(as, around, { selectionHtml: '<p> </p>' })).rejects.toThrow();
  });
});
