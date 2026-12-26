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
import { isContent, isNamedOther, LONG, textOf } from './surroundings';

// Readability removes elements for words in their classes and IDs. Some of these words often
// only say how an image is shown, as in "media-column", and then its images are lost.

const ORIGINAL_ID = 'data-clip-id';
const HARMLESS = new Set(['media', 'meta', 'scroll', 'widget']);

/**
 * Takes such words out of the names of what holds only images and drawings of the article.
 * For a copy of the page. Readability removes classes, so only IDs have to be restored.
 */
export function clearImageNames(doc: Document): void {
  doc.querySelectorAll(`[${ORIGINAL_ID}]`).forEach((el) => el.removeAttribute(ORIGINAL_ID));
  const aroundText = aroundMainText(doc);
  const holders = new Set<Element>();
  const others = new Set<Element>();
  // Images share what is around them. Each element is looked at only once.
  const known = new Map<Element, boolean>();
  const contents = new Map<Element, boolean>();
  for (const image of [...doc.querySelectorAll('img'), ...drawingsIn(doc)]) {
    if (isHidden(image)) continue;
    const around = holdersOf(image, known);
    const figure = image.closest('figure') ?? image;
    if (!contents.has(figure)) contents.set(figure, isContent(figure));
    const isOfArticle = contents.get(figure) && !isInOther(image, around, aroundText);
    const target = isOfArticle ? holders : others;
    around.forEach((el) => target.add(el));
  }
  for (const el of holders) {
    if (others.has(el)) continue;
    const names = el.getAttribute('class');
    if (names) el.setAttribute('class', withoutHarmless(names));
    if (el.id && withoutHarmless(el.id) !== el.id) {
      el.setAttribute(ORIGINAL_ID, el.id);
      el.id = withoutHarmless(el.id);
    }
  }
}

/** Gives the elements in what Readability returns their IDs again. */
export function restoreIds(root: Element): void {
  root.querySelectorAll(`[${ORIGINAL_ID}]`).forEach((el) => {
    const id = el.getAttribute(ORIGINAL_ID)!;
    el.removeAttribute(ORIGINAL_ID);
    // Readability may have given it that of another element.
    if (el.id === withoutHarmless(id)) el.id = id;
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

/** With something in their place: "pageMedia" must not become "page", which Readability keeps. */
function withoutHarmless(names: string): string {
  return names
    .replace(/([a-z])([A-Z])/g, '$1\0$2') // "mediaColumn" has two words
    .split(/([^A-Za-z\d]+)/)
    .map((word) => (HARMLESS.has(word.toLowerCase()) ? '_' : word))
    .join('')
    .replaceAll('\0', '');
}
