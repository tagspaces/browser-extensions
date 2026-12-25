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

import { isProbablyReaderable, Readability } from '@mozilla/readability';
import DOMPurify from 'dompurify';
import { absoluteSrcset } from './images';
import type { ClipOptions, PageSource } from './types';

// Addresses are only ever built from these. A base such as "javascript://x/"
// would otherwise turn a harmless relative link into a script.
const BASE_PROTOCOLS = ['http:', 'https:', 'ftp:', 'file:'];

export function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html');
}

/**
 * The content to save as an inert document: sanitized, with absolute addresses,
 * and reduced to the selection or the article if asked for.
 */
export function buildContentDocument(
  source: PageSource,
  options: Pick<ClipOptions, 'content' | 'keepHead' | 'stripStyles'>,
): Document {
  const { content = 'auto', keepHead = false, stripStyles = false } = options;
  const selection =
    content === 'auto' || content === 'selection' ? source.selectionHtml : undefined;
  const base = selection ? (source.baseUrl ?? source.url) : baseAddress(source);

  const doc = cleanDocument(source.html, keepHead);
  if (selection) doc.body.innerHTML = sanitize(selection);
  tidyAddresses(doc, base);

  if (!selection && (content === 'auto' || content === 'simplified')) {
    const article = extractArticle(doc);
    if (article) {
      doc.body.innerHTML = sanitize(article.content);
      // Readability can bring back addresses from lazy loading attributes.
      tidyAddresses(doc, base);
      addHeading(doc, article.title || source.title?.trim());
    }
  }

  if (stripStyles) {
    doc.querySelectorAll('style').forEach((style) => style.remove());
    doc.querySelectorAll('[style]').forEach((el) => el.removeAttribute('style'));
  }
  return doc;
}

/** The main article of a sanitized document, or null if it has none. */
export function extractArticle(doc: Document): { title: string; content: string } | null {
  if (!isProbablyReaderable(doc)) return null;
  try {
    // Readability changes the document it reads.
    const article = new Readability(doc.cloneNode(true) as Document).parse();
    if (!article?.content) return null;
    return { title: article.title?.trim() ?? '', content: article.content };
  } catch {
    return null; // the full page is better than nothing
  }
}

function sanitize(html: string, wholeDocument = false): string {
  return DOMPurify.sanitize(html, {
    FORBID_TAGS: ['script', 'link'],
    WHOLE_DOCUMENT: wholeDocument,
  });
}

function cleanDocument(html: string, keepHead: boolean): Document {
  if (keepHead) return parseHtml(sanitize(html, true));
  const doc = parseHtml('');
  doc.body.innerHTML = sanitize(html);
  return doc;
}

function addHeading(doc: Document, title: string | undefined): void {
  if (!title) return;
  const heading = doc.createElement('h1');
  heading.textContent = title;
  doc.body.prepend(heading, '\n');
}

function baseAddress(source: PageSource): string {
  if (source.baseUrl) return source.baseUrl;
  const href = parseHtml(source.html).querySelector('base[href]')?.getAttribute('href');
  if (!href) return source.url;
  try {
    const base = new URL(href, source.url);
    return BASE_PROTOCOLS.includes(base.protocol) ? base.href : source.url;
  } catch {
    return source.url;
  }
}

/** Makes relative addresses absolute and empties <source srcset>. */
function tidyAddresses(doc: Document, base: string): void {
  const usable = BASE_PROTOCOLS.some((protocol) => base.toLowerCase().startsWith(protocol));
  const resolve = (address: string) => (usable ? absoluteAddress(address, base) : address);
  const rewrite = (selector: string, attribute: string) =>
    doc.querySelectorAll(selector).forEach((el) => {
      el.setAttribute(attribute, resolve(el.getAttribute(attribute)!));
    });

  rewrite('a[href], area[href]', 'href');
  rewrite('img[src], video[src], audio[src], source[src], track[src], input[src]', 'src');
  rewrite('video[poster]', 'poster');
  doc.querySelectorAll('img[srcset]').forEach((img) => {
    img.setAttribute('srcset', absoluteSrcset(img.getAttribute('srcset')!, resolve));
  });
  doc.querySelectorAll('source').forEach((el) => el.setAttribute('srcset', ''));
  doc.querySelectorAll('img').forEach((img) => tidyLazyAttributes(img, resolve));
}

// Readability copies these into src and srcset, and would resolve relative ones
// against the address of whatever is running this code.
function tidyLazyAttributes(img: Element, resolve: (address: string) => string): void {
  for (const { name, value } of Array.from(img.attributes)) {
    if (!name.startsWith('data-')) continue;
    if (/\.(jpg|jpeg|png|webp)\s+\d/i.test(value))
      img.setAttribute(name, absoluteSrcset(value, resolve));
    else if (/^\s*\S+\.(jpg|jpeg|png|webp)\S*\s*$/i.test(value))
      img.setAttribute(name, resolve(value));
  }
}

// Leaves alone what is absolute already, points into this page or is not an address.
function absoluteAddress(address: string, base: string): string {
  if (/^\s*($|#|[a-z][a-z0-9+.-]*:)/i.test(address)) return address;
  try {
    return new URL(address, base).href;
  } catch {
    return address;
  }
}
