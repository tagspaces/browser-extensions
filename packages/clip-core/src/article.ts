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
import { drawingsIn, isHidden } from './drawings';

/** Numbers the elements to find again in what Readability returns. */
const PART = 'data-clip-part';
/** From this length on, a paragraph is text of an article and not a caption or a label. */
const LONG = 80;

interface Article {
  title: string;
  root: Element;
  /** The numbered elements of the document that are in it. */
  parts: Element[];
}

/**
 * The main article of a sanitized document, or null if it has none. `pageTitle` is for
 * documents that don't have it themselves.
 */
export function extractArticle(
  doc: Document,
  base: string,
  pageTitle = '',
): { title: string; content: string } | null {
  if (!isProbablyReaderable(doc)) return null;
  const article = read(doc, partsOf(doc), base);
  if (!article) return null;
  article.title ||= pageTitle.trim();
  addLeftOut(doc, article, base);
  return { title: article.title, content: article.root.innerHTML };
}

/** What is numbered: text and images, to tell what of the page is in the article. */
function partsOf(root: ParentNode): Element[] {
  return [...root.querySelectorAll('p, pre, li, img'), ...drawingsIn(root)];
}

/** Runs Readability. `parts` are the elements to look for, in the order of `partsOf(doc)`. */
function read(
  doc: Document,
  parts: Element[],
  base: string,
  charThreshold?: number,
): Article | null {
  try {
    // Readability changes the document it reads.
    const copy = doc.cloneNode(true) as Document;
    // It resolves addresses against these, which would otherwise be those of the
    // page running this code. Both the same, so that "#..." links stay as they are.
    Object.defineProperties(copy, { baseURI: { value: base }, documentURI: { value: base } });
    // The page's own ones, so that only those from here are left.
    copy.querySelectorAll(`[${PART}]`).forEach((el) => el.removeAttribute(PART));
    const copies = partsOf(copy);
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
    const found: Element[] = [];
    root.querySelectorAll(`[${PART}]`).forEach((el) => {
      const i = Number(el.getAttribute(PART));
      found.push(parts[i]!);
      el.removeAttribute(PART);
      const drawing = drawings.get(i);
      if (drawing) el.replaceWith(drawing);
    });
    return { title: article.title?.trim() ?? '', root, parts: found };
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

// Readability picks one element. If a page has the introduction and its chart in one of
// their own, they are not in the article. What follows adds them, and rather too little
// than too much: next to other figures there is advertising, or the start of another article.

function addLeftOut(doc: Document, article: Article, base: string): void {
  const [start] = article.parts;
  const page = article.root.firstElementChild;
  if (!start || !page) return;
  const before = doc.createDocumentFragment();
  const after = doc.createDocumentFragment();
  let text = textOf(article.root);
  for (const block of blocksLeftOut(doc, article, start, text)) {
    const content = cleanBlock(block, article.title, text, base);
    if (!content) continue;
    text += ` ${textOf(content)}`;
    const target = isBefore(block, start) ? before : after;
    while (content.firstChild) target.append(content.firstChild);
  }
  page.prepend(before);
  page.append(after);
}

/** The elements around figures that are not in the article, with text that isn't either. */
function blocksLeftOut(doc: Document, article: Article, start: Element, text: string): Element[] {
  const imagesOf = (el: Element) =>
    Array.from(el.querySelectorAll('img[src]'), (img) => img.getAttribute('src'));
  const images = new Set(imagesOf(article.root));
  const isInArticle = (figure: Element) =>
    article.parts.some((part) => figure.contains(part)) ||
    imagesOf(figure).some((address) => images.has(address));

  const blocks = new Set<Element>();
  for (const figure of figuresIn(doc)) {
    if (isInArticle(figure) || !isContent(figure)) continue;
    const block = blockAround(figure);
    if (
      block &&
      !article.parts.some((part) => block.contains(part)) &&
      Array.from(block.children).some((el) => !el.contains(figure) && isNewText(el, text)) &&
      isPartOfArticle(block, start)
    )
      blocks.add(block);
  }
  return Array.from(blocks)
    .filter((block) => !hasAncestorIn(blocks, block))
    .sort((a, b) => (isBefore(a, b) ? -1 : 1));
}

/** Drawings, with the <figure> they are in, and each <figure> with an image. */
function figuresIn(doc: Document): Set<Element> {
  return new Set([
    ...drawingsIn(doc).map((svg) => svg.closest('figure') ?? svg),
    ...Array.from(doc.querySelectorAll('figure')).filter((figure) => figure.querySelector('img')),
  ]);
}

/** The nearest element that has paragraphs besides the figure. */
function blockAround(figure: Element): Element | null {
  let block = figure.parentElement;
  const hasParagraphs = (el: Element) =>
    Array.from(el.querySelectorAll('p')).some((p) => !figure.contains(p) && textOf(p));
  while (block && !hasParagraphs(block)) block = block.parentElement;
  return block;
}

function isNewText(el: Element, text: string): boolean {
  const own = el.localName === 'p' ? textOf(el) : '';
  return own.length >= LONG && !text.includes(own);
}

const BESIDES =
  'nav, aside, footer, header, form, dialog, [role="navigation"], [role="complementary"], ' +
  '[role="contentinfo"], [role="banner"], [role="dialog"]';

/** Whether a figure is part of the text, and not of what is around it or a link to more. */
function isContent(figure: Element): boolean {
  if (figure.closest(BESIDES) || isHidden(figure)) return false;
  const links = [figure.closest('a[href]'), ...figure.querySelectorAll('a[href]')];
  return !links.some((link) => link?.querySelector('img, svg') && leadsElsewhere(link));
}

// An image can be a link to a larger one.
function leadsElsewhere(link: Element): boolean {
  return !/^\s*#|\.(avif|gif|jpe?g|png|svg|webp)([?#]|$)/i.test(link.getAttribute('href')!);
}

/** Words that pages use in classes and IDs for what does not belong to the article. */
const OTHER = new RegExp(
  '^(ads?|advert\\w*|aside|authors?|banner|bios?|breadcrumbs?|byline|cards?|comments?|community|' +
    'consent|cookies?|cta|disqus|footer|gdpr|menu|modal|nav|newsletters?|outbrain|overlay|' +
    'partners?|popular|popup|promo\\w*|recirc\\w*|recommend\\w*|related|replies|share|sidebar|' +
    'signup|social|sponsor\\w*|subscri\\w*|taboola|teasers?|trending|widgets?)$',
);

function namesOther(name: string): boolean {
  const words = name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().split(/[^a-z\d]+/);
  // Such as "content-and-sidebar", which is around both
  if (words.some((word) => /^(and|has|no|with)$/.test(word))) return false;
  return words.some((word) => OTHER.test(word));
}

/** Whether a block seems to belong to the article that starts with `start`. */
function isPartOfArticle(block: Element, start: Element): boolean {
  const own = block.closest('article');
  if (own && !own.contains(start)) return false;
  for (let el: Element | null = block; el && !el.contains(start); el = el.parentElement) {
    const names = `${el.getAttribute('class') ?? ''} ${el.id}`.split(/\s+/);
    if (names.some(namesOther)) return false;
  }
  return !Array.from(block.querySelectorAll('h1, h2, h3, h4, h5, h6')).some((heading) =>
    [heading.closest('a[href]'), ...heading.querySelectorAll('a[href]')].some(
      (link) => link && leadsElsewhere(link),
    ),
  );
}

/** What Readability makes of the block alone, without what is in `text`, or null if in doubt. */
function cleanBlock(block: Element, title: string, text: string, base: string): Element | null {
  const doc = block.ownerDocument.implementation.createHTMLDocument(title);
  doc.body.append(doc.importNode(block, true));
  // Any length will do. Otherwise Readability would try again and remove less.
  const cleaned = read(doc, partsOf(block), base, 1);
  if (!cleaned) return null;
  const { root } = cleaned;
  if (!cleaned.parts.some((part) => /^(img|svg)$/.test(part.localName))) return null;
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

function textOf(el: Element): string {
  return el.textContent!.replace(/\s+/g, ' ').trim();
}

function isBefore(a: Element, b: Element): boolean {
  return !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
}

function hasAncestorIn(elements: Set<Element>, el: Element): boolean {
  for (let each = el.parentElement; each; each = each.parentElement)
    if (elements.has(each)) return true;
  return false;
}
