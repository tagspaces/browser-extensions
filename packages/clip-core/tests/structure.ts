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

// Test helpers: the sample pages, the old extension's output and a way to compare HTML.
import { readFileSync } from 'node:fs';
import images from '../../../e2e/images.json';
import type { ClipOptions, PageSource } from '../src/types';

export const HOST = '127.0.0.1:1234';
export const SCREENSHOT =
  'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';

const read = (path: string) => readFileSync(path, 'utf8').replaceAll('PORT', '1234');

interface Recording {
  url: string;
  title: string;
  saves: { mode: 'default' | 'full' | 'markdown'; content: string }[];
}

export function recording(page: string) {
  // The recordings have the whole "127.0.0.1:port" written as 127.0.0.1:PORT.
  const data = JSON.parse(read(`tests/recordings/${page}.json`)) as Recording;
  return { ...data, saved: (mode: string) => data.saves.find((save) => save.mode === mode)! };
}

export function sourceFor(page: string): PageSource {
  const html = read(`e2e/pages/${page}.html`);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return {
    html,
    url: recording(page).url,
    title: doc.title,
    // The recorder selected everything inside #pick.
    selectionHtml: doc.querySelector('#pick')?.innerHTML,
  };
}

export function imageData(path: string): string {
  return `data:image/png;base64,${(images as Record<string, string>)[path]}`;
}

export async function fetchImage(url: string): Promise<string | null> {
  const { host, pathname } = new URL(url);
  return host === HOST && pathname in images ? imageData(pathname) : null;
}

export function legacyOptions(mode: 'default' | 'full'): ClipOptions {
  return {
    fetchImage,
    content: mode === 'full' ? 'full' : 'auto',
    embedImages: true,
    keepHead: false,
    fitImages: true,
    createdWith: 'TagSpaces Web Clipper (Chrome)',
    clippedAt: '2026-01-02T03:04:05.000Z',
    screenshot: SCREENSHOT,
  };
}

/** HTML as an indented tree, without the differences that do not matter. */
export function outline(html: string): string {
  const lines: string[] = [];
  const walk = (node: Node, indent: string) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (node.textContent?.trim()) lines.push(indent + JSON.stringify(node.textContent));
      return;
    }
    if (!(node instanceof Element)) return;
    const attributes = Array.from(node.attributes)
      .filter(({ name }) => name !== 'data-scrappedon')
      .map(({ name, value }) => ` ${name}=${JSON.stringify(value)}`)
      .sort();
    lines.push(`${indent}<${node.localName}${attributes.join('')}>`);
    node.childNodes.forEach((child) => walk(child, `${indent}  `));
  };
  walk(new DOMParser().parseFromString(html, 'text/html').documentElement, '');
  return lines.join('\n');
}
