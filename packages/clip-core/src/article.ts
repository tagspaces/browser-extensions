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
import { drawingsIn } from './drawings';
import { keepFigureBoxes } from './figure-boxes';
import { clearImageNames, restoreIds } from './image-names';
import { imagesOfPage } from './page-images';

/** Numbers the elements to find again in what Readability returns. */
const PART = 'data-clip-part';

export interface Article {
  /** Empty if the document says nothing about it. */
  title: string;
  /** What Readability returns, in which its own element is the only child. */
  root: Element;
  /** The numbered elements of the document that are in it. */
  parts: Element[];
}

/** The main article of a sanitized document, or null if it has none. */
export function findArticle(doc: Document, base: string): Article | null {
  return isProbablyReaderable(doc) ? read(doc, base) : null;
}

/** What is numbered: text and images, to tell what of the page is in the article. */
function partsOf(doc: Document): Element[] {
  return [...doc.querySelectorAll('p, pre, li, img'), ...drawingsIn(doc)];
}

/** What Readability makes of a document. */
export function read(doc: Document, base: string, charThreshold?: number): Article | null {
  try {
    // Readability changes the document it reads.
    const copy = doc.cloneNode(true) as Document;
    // It resolves addresses against these, which would otherwise be those of the
    // page running this code. Both the same, so that "#..." links stay as they are.
    Object.defineProperties(copy, { baseURI: { value: base }, documentURI: { value: base } });
    // The page's own ones, so that only those from here are left.
    copy.querySelectorAll(`[${PART}]`).forEach((el) => el.removeAttribute(PART));
    const copies = partsOf(copy);
    const images = imagesOfPage(copy);
    clearImageNames(copy, images);
    keepFigureBoxes(images);
    const drawings = new Map<number, Element>();
    copies.forEach((el, i) => {
      if (el.localName !== 'svg') return el.setAttribute(PART, String(i));
      drawings.set(i, el);
      el.replaceWith(standIn(el, i));
    });

    const article = new Readability<Element>(copy, {
      charThreshold,
      serializer: (node) => node as Element,
    }).parse();
    if (!article?.content?.innerHTML) return null;

    const root = article.content;
    const originals = partsOf(doc);
    const parts: Element[] = [];
    root.querySelectorAll(`[${PART}]`).forEach((el) => {
      const i = Number(el.getAttribute(PART));
      const original = originals[i];
      if (original) parts.push(original);
      el.removeAttribute(PART);
      const drawing = drawings.get(i);
      if (drawing) el.replaceWith(drawing);
    });
    restoreIds(root);
    return { title: article.title?.trim() ?? '', root, parts };
  } catch {
    return null; // the full page is better than nothing
  }
}

/**
 * An image in the place of a drawing: Readability takes an SVG for empty. In a paragraph
 * of its own, as it removes what has several images and no paragraphs.
 */
function standIn(drawing: Element, number: number): Element {
  const doc = drawing.ownerDocument;
  const image = doc.createElement('img');
  image.setAttribute('src', 'data:,');
  // A paragraph in a paragraph would not survive being parsed again.
  const element = drawing.closest('p') ? image : doc.createElement('p');
  if (element !== image) element.append(image);
  element.setAttribute(PART, String(number));
  return element;
}
