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
import { injectFrontMatter } from '../src/front-matter';

const meta = { url: 'https://e.com', date: 'TIME' };

describe('injectFrontMatter', () => {
  it('adds front matter with url, date and tags', () => {
    expect(injectFrontMatter('# Hi', { ...meta, tags: ['a b', 'c"d'] })).toBe(
      '---\nurl: "https://e.com"\ndate: "TIME"\ntags:\n  - "a b"\n  - "c\\"d"\n---\n\n# Hi',
    );
  });

  it('leaves out an empty tag list', () => {
    expect(injectFrontMatter('# Hi', { ...meta, tags: [] })).toBe(
      '---\nurl: "https://e.com"\ndate: "TIME"\n---\n\n# Hi',
    );
  });

  it('escapes quotes, backslashes and line breaks', () => {
    const result = injectFrontMatter('x', {
      url: 'https://e.com/?q="t"',
      date: 'TIME',
      tags: ['a\\b\nc'],
    });
    expect(result).toContain('url: "https://e.com/?q=\\"t\\""\n');
    expect(result).toContain('  - "a\\\\b\\nc"\n');
  });

  it('adds the missing keys to existing front matter', () => {
    const existing = '---\ntitle: "Post"\n---\n\n# Hello';
    expect(injectFrontMatter(existing, { ...meta, tags: ['tag1'] })).toBe(
      '---\ntitle: "Post"\nurl: "https://e.com"\ndate: "TIME"\ntags:\n  - "tag1"\n---\n\n# Hello',
    );
  });

  it('keeps keys the front matter already has', () => {
    const existing = '---\nurl: "https://old.com"\n---\n\ncontent';
    expect(injectFrontMatter(existing, meta)).toBe(
      '---\nurl: "https://old.com"\ndate: "TIME"\n---\n\ncontent',
    );
  });

  it('does not take a longer key for the same one', () => {
    const existing = '---\nsource_url: "https://old.com"\n---\n\ncontent';
    expect(injectFrontMatter(existing, meta)).toContain('\nurl: "https://e.com"\n');
  });

  it('keeps $ characters in the address as they are', () => {
    const result = injectFrontMatter('---\na: 1\n---', { url: 'https://e.com/$&$1', date: 'TIME' });
    expect(result).toBe('---\na: 1\nurl: "https://e.com/$&$1"\ndate: "TIME"\n---');
  });
});
