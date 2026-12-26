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

import { buildContentDocument, hasContent, parseHtml, selectionOf } from './document';
import { drawingsIn } from './drawings';
import { embedImages } from './images';
import { withoutLogin } from './logins';
import { NoContentError, type ClipOptions, type PageSource } from './types';

const FIT_IMAGES =
  'img, figure, video { max-width: 100%; height: auto; } html { overflow-x: hidden; }';

/** The attributes that apply to all of a page, and their valid values. */
const LANGUAGE = {
  dir: /^(ltr|rtl|auto)$/i,
  // Such as "zh-Hant-TW" or "x-klingon"
  lang: /^([a-z]{2,8}|[ix](?=-))(-[a-z0-9]{1,8})*$/i,
};

/** The page as a self-contained HTML file without active content. A RangeError if it gets too long. */
export async function toHtml(source: PageSource, options: ClipOptions): Promise<string> {
  const doc = buildContentDocument(source, options);
  if (options.mustHaveContent && !hasContent(doc)) throw new NoContentError('Nothing to see');
  await embedImages(doc, options, source.url);
  if (options.fitImages) fitImages(doc);
  setLanguage(doc, source, options);
  addMetadata(doc, source, options);
  const html = doc.documentElement.outerHTML;
  // Where all other texts throw this, Chrome gives an empty one: from 537 million characters on.
  if (!html) throw new RangeError('Invalid string length');
  return `<!DOCTYPE html>\n${html}`;
}

function fitImages(doc: Document): void {
  const drawings = new Set<Element>(drawingsIn(doc));
  doc.querySelectorAll('svg').forEach((svg) => {
    if (svg.style.maxWidth || isPartOf(drawings, svg)) return;
    const limit = `max-width: ${drawings.has(svg) ? '100%' : '100px'};`;
    // As text: setting svg.style would rewrite the whole attribute, which decodes
    // escapes that sanitizing let through only because they were encoded.
    // In front: nothing in the old value can then swallow it.
    const style = svg.getAttribute('style');
    svg.setAttribute('style', style ? `${limit} ${style}` : limit);
  });
  const style = doc.createElement('style');
  style.setAttribute('type', 'text/css');
  style.textContent = FIT_IMAGES;
  doc.head.append(style);
}

function isPartOf(drawings: Set<Element>, svg: Element): boolean {
  const around = svg.parentElement?.closest('svg');
  return !!around && (drawings.has(around) || isPartOf(drawings, around));
}

/** Text direction and language, as the page has them where the content is from. */
function setLanguage(doc: Document, source: PageSource, { content }: ClipOptions): void {
  const { selectionDir, selectionLang } = source;
  const isSelection = !!selectionOf(source, content);
  const selected = isSelection ? { dir: selectionDir, lang: selectionLang } : {};
  const { documentElement, body } = parseHtml(source.html);
  for (const [name, valid] of Object.entries(LANGUAGE)) {
    const given = selected[name as keyof typeof LANGUAGE];
    const values =
      given === undefined ? [documentElement, body].map((el) => el.getAttribute(name)) : [given];
    const value = values.find((each) => each && valid.test(each));
    if (value) doc.documentElement.setAttribute(name, value);
    else doc.documentElement.removeAttribute(name);
    // That of the page, if its <body> was kept, would count more.
    if (isSelection) doc.body.removeAttribute(name);
  }
}

// Sanitizing has removed every <meta>, so there is no other charset.
function addMetadata(doc: Document, source: PageSource, options: ClipOptions): void {
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  doc.head.prepend(charset);

  doc.body.setAttribute('data-createdwith', options.createdWith);
  doc.body.setAttribute('data-sourceurl', withoutLogin(source.url));
  doc.body.setAttribute('data-scrappedon', options.clippedAt);
  if (options.screenshot) doc.body.setAttribute('data-screenshot', options.screenshot);
}
