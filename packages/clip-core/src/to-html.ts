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

import { buildContentDocument } from './document';
import { embedImages } from './images';
import type { ClipOptions, PageSource } from './types';

const FIT_IMAGES =
  'img, figure, video { max-width: 100%; height: auto; } html { overflow-x: hidden; }';

/** The page as a self-contained HTML file without active content. A RangeError if it gets too long. */
export async function toHtml(source: PageSource, options: ClipOptions): Promise<string> {
  const doc = buildContentDocument(source, options);
  await embedImages(doc, options, source.url);
  if (options.fitImages) fitImages(doc);
  addMetadata(doc, source, options);
  const html = doc.documentElement.outerHTML;
  // Where all other texts throw this, Chrome gives an empty one: from 537 million characters on.
  if (!html) throw new RangeError('Invalid string length');
  return `<!DOCTYPE html>\n${html}`;
}

function fitImages(doc: Document): void {
  doc.querySelectorAll('svg').forEach((svg) => {
    if (svg.style.maxWidth) return;
    // As text: setting svg.style would rewrite the whole attribute, which decodes
    // escapes that sanitizing let through only because they were encoded.
    // In front: nothing in the old value can then swallow it.
    const style = svg.getAttribute('style');
    svg.setAttribute('style', style ? `max-width: 100px; ${style}` : 'max-width: 100px;');
  });
  const style = doc.createElement('style');
  style.setAttribute('type', 'text/css');
  style.textContent = FIT_IMAGES;
  doc.head.append(style);
}

// Sanitizing has removed every <meta>, so there is no other charset.
function addMetadata(doc: Document, source: PageSource, options: ClipOptions): void {
  const charset = doc.createElement('meta');
  charset.setAttribute('charset', 'utf-8');
  doc.head.prepend(charset);

  doc.body.setAttribute('data-createdwith', options.createdWith);
  doc.body.setAttribute('data-sourceurl', source.url);
  doc.body.setAttribute('data-scrappedon', options.clippedAt);
  if (options.screenshot) doc.body.setAttribute('data-screenshot', options.screenshot);
}
