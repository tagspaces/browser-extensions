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


import { read, type Article } from './article';
import { drawingsIn } from './drawings';
import { isContent, isNamedOther, leadsElsewhere, LONG, textOf } from './surroundings';

// Readability picks one element. If a page has the introduction and its chart in one of
// their own, they are not in the article. What is here adds them, if there is evidence that
// they belong to it: next to other figures there is advertising, or a link to more to read.

/** No more figures than this are looked at. A page with more of them is a list. */
const MAX_FIGURES = 200;

const LINKED_HEADING = ':is(h1, h2, h3, h4, h5, h6) a[href], a[href] :is(h1, h2, h3, h4, h5, h6)';

/** Adds the text around figures that is not in the article although it belongs to it. */
export function addLeftOut(doc: Document, article: Article, title: string, base: string): void {
  try {
    const page = article.root.firstElementChild;
    const container = commonAncestor(article.parts);
    if (!page || !container) return;
    const before = doc.createDocumentFragment();
    const after = doc.createDocumentFragment();
    let text = textOf(article.root);
    for (const block of blocksLeftOut(doc, article, container, text)) {
      const content = cleanBlock(block, title, text, base);
      if (!content) continue;
      text += ` ${textOf(content)}`;
      const target = isBefore(block, container) ? before : after;
      while (content.firstChild) target.append(content.firstChild);
    }
    page.prepend(before);
    page.append(after);
  } catch {
    // The article without it is better than nothing, and nothing was added yet.
  }
}

/** The elements around figures outside of the article, with text that belongs to it. */
function blocksLeftOut(
  doc: Document,
  article: Article,
  container: Element,
  text: string,
): Element[] {
  const images = new Set(imagesOf(article.root));
  const withParts = ancestorsOf(article.parts);
  // Only in there can be paragraphs beside a figure.
  const withText = ancestorsOf(
    Array.from(doc.querySelectorAll('p')).filter((p) => !p.closest('figure') && textOf(p)),
  );
  const isInArticle = (figure: Element) =>
    withParts.has(figure) ||
    article.parts.includes(figure) ||
    imagesOf(figure).some((address) => images.has(address));

  const blocks = new Map<Element, boolean>();
  for (const figure of [...figuresIn(doc)].slice(0, MAX_FIGURES)) {
    if (isInArticle(figure) || !isContent(figure)) continue;
    let block = figure.parentElement;
    while (block && !withText.has(block)) block = block.parentElement;
    if (!block || blocks.has(block)) continue;
    blocks.set(
      block,
      // Else Readability has cut it out of the article.
      !withParts.has(block) &&
        !container.contains(block) &&
        hasTextOfArticle(block, text) &&
        !isLinkToMore(block) &&
        isBesideArticle(block, container),
    );
  }
  const found = new Set(Array.from(blocks.keys()).filter((block) => blocks.get(block)));
  return Array.from(found)
    .filter((block) => !hasAncestorIn(found, block))
    .sort((a, b) => (isBefore(a, b) ? -1 : 1));
}

/** Drawings, with the <figure> they are in, and each <figure> with an image. */
function figuresIn(doc: Document): Set<Element> {
  return new Set([
    ...drawingsIn(doc).map((svg) => svg.closest('figure') ?? svg),
    ...Array.from(doc.querySelectorAll('figure')).filter((figure) => figure.querySelector('img')),
  ]);
}

/** Whether a block stands beside the article in the same part of the page, and is no list item. */
function isBesideArticle(block: Element, container: Element): boolean {
  for (const name of ['article', 'main'])
    if (block.closest(name) !== container.closest(name)) return false;
  for (let el: Element | null = block; el && !el.contains(container); el = el.parentElement)
    if (el.localName === 'li' || isNamedOther(el) || hasAlike(el, container)) return false;
  return true;
}

/**
 * Whether there are others like it: a list or a grid has an image and text in each item.
 * A logo with a short line is none, so the text has to be long or have a heading with a link.
 */
function hasAlike(el: Element, container: Element): boolean {
  const has = (other: Element, name: string) => other.getElementsByTagName(name).length > 0;
  let other = el.parentElement?.firstElementChild;
  for (; other; other = other.nextElementSibling)
    if (
      other !== el &&
      other.localName === el.localName &&
      has(other, 'p') &&
      (has(other, 'img') || has(other, 'svg')) &&
      !other.contains(container) &&
      (other.querySelector(LINKED_HEADING) ||
        Array.from(other.querySelectorAll('p')).some((p) => textOf(p).length >= LONG))
    )
      return true;
  return false;
}

/** Whether there is a link beside the text, such as "Read more" or "Buy now". */
function isLinkToMore(block: Element): boolean {
  return Array.from(block.querySelectorAll('a[href]')).some((link) => {
    if (link.closest('figure') || !leadsElsewhere(link)) return false;
    const paragraph = link.closest('p');
    return !paragraph || textOf(paragraph).length < LONG;
  });
}

/** Two long paragraphs that are new, or one next to a drawing. A photo is in teasers, too. */
function hasTextOfArticle(block: Element, text: string): boolean {
  const paragraphs = Array.from(block.children).filter((el) => isNewText(el, text));
  return paragraphs.length > 1 || (paragraphs.length === 1 && drawingsIn(block).length > 0);
}

function isNewText(el: Element, text: string): boolean {
  const own = el.localName === 'p' ? textOf(el) : '';
  return own.length >= LONG && !text.includes(own);
}

/** What Readability makes of the block alone, without what is in `text`, or null if in doubt. */
function cleanBlock(block: Element, title: string, text: string, base: string): Element | null {
  const doc = block.ownerDocument.implementation.createHTMLDocument(title);
  doc.body.append(doc.importNode(block, true));
  // Any length will do. Otherwise Readability would try again and remove less.
  const cleaned = read(doc, base, 1);
  if (!cleaned?.parts.some((part) => /^(img|svg)$/.test(part.localName))) return null;
  const { root } = cleaned;
  // Short text can be there twice for a reason.
  root.querySelectorAll('p, li, pre, blockquote, h2, h3, h4, h5, h6').forEach((el) => {
    const own = textOf(el);
    if (own.length >= 25 && text.includes(own)) el.remove();
  });
  if (!Array.from(root.querySelectorAll('p')).some((p) => isNewText(p, text))) return null;
  const besides = root.cloneNode(true) as Element;
  besides.querySelectorAll('figure, svg').forEach((el) => el.remove());
  const linked = Array.from(besides.querySelectorAll('a[href]'), textOf).join('');
  // The share of links that Readability accepts in text next to the article
  return linked.length < textOf(besides).length / 4 ? root.firstElementChild : null;
}

function imagesOf(el: Element): (string | null)[] {
  return Array.from(el.querySelectorAll('img[src]'), (img) => img.getAttribute('src'));
}

/** The smallest element around all of these. */
function commonAncestor(elements: Element[]): Element | null {
  let ancestor = elements[0]?.parentElement ?? null;
  for (const el of elements)
    while (ancestor && !ancestor.contains(el)) ancestor = ancestor.parentElement;
  return ancestor;
}

function ancestorsOf(elements: Element[]): Set<Element> {
  const ancestors = new Set<Element>();
  for (const el of elements)
    for (let each = el.parentElement; each && !ancestors.has(each); each = each.parentElement)
      ancestors.add(each);
  return ancestors;
}

function isBefore(a: Element, b: Element): boolean {
  return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function hasAncestorIn(elements: Set<Element>, el: Element): boolean {
  for (let each = el.parentElement; each; each = each.parentElement)
    if (elements.has(each)) return true;
  return false;
}
