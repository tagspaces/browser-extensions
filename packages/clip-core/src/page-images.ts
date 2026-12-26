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


import { drawingsIn, isHidden } from './drawings';
import { HARMLESS } from './image-names';
import { isContent, isNamedOther, LONG, textOf } from './surroundings';

/** An image or a drawing of the page, and what the page says about it. */
export interface PageImage {
  element: Element;
  /** The elements around it without text, except for what is in a figure. From the inside out. */
  holders: Element[];
  isHidden: boolean;
  /** Visible, no link to something else, and in nothing that is named for something else. */
  isOfArticle: boolean;
}

export function imagesOfPage(doc: Document): PageImage[] {
  const aroundText = aroundMainText(doc);
  // Images share what is around them. Each element is looked at only once.
  const texts = new Map<Element, boolean>();
  const contents = new Map<Element, boolean>();
  return [...doc.querySelectorAll('img'), ...drawingsIn(doc)].map((element) => {
    const holders = holdersOf(element, texts);
    const figure = element.closest('figure') ?? element;
    if (!contents.has(figure)) contents.set(figure, isContent(figure));
    return {
      element,
      holders,
      isHidden: isHidden(element),
      isOfArticle:
        !isHidden(element) && contents.get(figure)! && !isInOther(element, holders, aroundText),
    };
  });
}

/** The elements around an image without text, except for what is in a figure. */
function holdersOf(image: Element, known: Map<Element, boolean>): Element[] {
  const holders: Element[] = [];
  const { body } = image.ownerDocument;
  for (let el = image.parentElement; el && el !== body; el = el.parentElement) {
    if (!known.has(el)) known.set(el, hasOwnText(el));
    if (known.get(el)) break;
    holders.push(el);
  }
  return holders;
}

function hasOwnText(el: Element): boolean {
  if (el.closest('figure')) return false;
  const texts = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const { data, parentElement } = texts.currentNode as Text;
    if (data.trim() && !parentElement!.closest('figure, svg, style')) return true;
  }
  return false;
}

/**
 * The smallest element with most of the long paragraphs of the page, and those around it.
 * That is where the article is, whatever their names say.
 */
function aroundMainText(doc: Document): Set<Element> {
  const around = new Set<Element>();
  const texts = Array.from(doc.querySelectorAll('p')).filter((p) => textOf(p).length >= LONG);
  if (texts.length < 2) return around;
  // An element with more than half of them has the one in the middle, and those next to it.
  let first = Math.floor(texts.length / 2);
  let last = first;
  for (let el = texts[first]!.parentElement; el; el = el.parentElement) {
    while (first > 0 && el.contains(texts[first - 1]!)) first--;
    while (last < texts.length - 1 && el.contains(texts[last + 1]!)) last++;
    if (last - first + 1 > texts.length / 2) around.add(el);
  }
  return around;
}

/** Whether something around the image, up to the text of the article, has a name for others. */
function isInOther(image: Element, holders: Element[], aroundText: Set<Element>): boolean {
  for (let el = image.parentElement; el && !aroundText.has(el); el = el.parentElement)
    if (isNamedOther(el, holders.includes(el) ? HARMLESS : undefined)) return true;
  return false;
}
