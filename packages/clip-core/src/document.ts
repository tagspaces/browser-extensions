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

import DOMPurify from 'dompurify';
import { findArticle } from './article';
import { absoluteSrcset } from './images';
import { addLeftOut } from './left-out';
import { removeLogins, titleWithoutLogin, withoutLogin } from './logins';
import type { ClipOptions, ContentChoice, PageSource } from './types';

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
  const selection = selectionOf(source, content);
  const base = usableBase(
    (selection ? source.selectionBaseUrl : undefined) ??
      source.baseUrl ??
      (selection ? source.url : baseElementAddress(source)),
  );

  const doc = cleanDocument(source.html, keepHead);
  if (selection) doc.body.innerHTML = sanitize(selection);
  tidyAddresses(doc, base);

  if (!selection && (content === 'auto' || content === 'simplified')) {
    const article = findArticle(doc, base);
    if (article) {
      const title = titleWithoutLogin(article.title) || pageTitle(source).trim();
      addLeftOut(doc, article, title, base);
      doc.body.innerHTML = sanitize(article.root.innerHTML);
      // Readability can bring back a <source srcset>.
      tidyAddresses(doc, base);
      addHeading(doc, title);
    }
  }

  if (stripStyles) {
    doc.querySelectorAll('style').forEach((style) => style.remove());
    doc.querySelectorAll('[style]').forEach((el) => el.removeAttribute('style'));
  }
  return doc;
}

/** Whether there is something to see in a sanitized document. */
export function hasContent(doc: Document): boolean {
  if (doc.querySelector('img, svg, video, audio')) return true;
  const body = doc.body.cloneNode(true) as HTMLElement;
  body.querySelectorAll('style').forEach((style) => style.remove());
  return !!body.textContent!.trim();
}

/** The HTML of the selection if that is what is saved. */
export function selectionOf(
  { selectionHtml }: PageSource,
  content: ContentChoice = 'auto',
): string | undefined {
  return content === 'auto' || content === 'selection' ? selectionHtml : undefined;
}

/** The given title, else the one in the page's <title>. It can be the page's address. */
export function pageTitle(source: PageSource): string {
  return titleWithoutLogin(source.title ?? parseHtml(source.html).title);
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

function addHeading(doc: Document, title: string): void {
  if (!title) return;
  const heading = doc.createElement('h1');
  heading.textContent = title;
  doc.body.prepend(heading, '\n');
}

function baseElementAddress(source: PageSource): string {
  const href = parseHtml(source.html).querySelector('base[href]')?.getAttribute('href');
  if (!href) return source.url;
  try {
    const base = new URL(href, source.url);
    return BASE_PROTOCOLS.includes(base.protocol) ? base.href : source.url;
  } catch {
    return source.url;
  }
}

// Nothing resolves against "about:blank", so relative addresses stay as they are.
function usableBase(address: string): string {
  try {
    return BASE_PROTOCOLS.includes(new URL(address).protocol)
      ? withoutLogin(address)
      : 'about:blank';
  } catch {
    return 'about:blank';
  }
}

/** Makes relative addresses absolute, without any login, and empties <source srcset>. */
function tidyAddresses(doc: Document, base: string): void {
  const resolve = (address: string) => absoluteAddress(address, base);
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
  removeLogins(doc, new URL(base).protocol);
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
