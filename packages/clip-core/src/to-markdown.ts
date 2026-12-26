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

import TurndownService from 'turndown';
import { buildContentDocument } from './document';
import { descriptionOf, drawingAsImage, drawingsIn } from './drawings';
import { injectFrontMatter } from './front-matter';
import { embedImages } from './images';
import { NoContentError, type ClipOptions, type PageSource } from './types';

// Marks where code spans begin and end, and where links begin. Parsed HTML has no NUL.
const SPAN_EDGE = '\0';
const LINK_START = '\0[';

// The elements Turndown keeps on lines of their own.
const TURNDOWN_BLOCKS = new Set(
  (
    'ADDRESS ARTICLE ASIDE AUDIO BLOCKQUOTE BODY CANVAS CENTER DD DIR DIV DL DT FIELDSET ' +
    'FIGCAPTION FIGURE FOOTER FORM FRAMESET H1 H2 H3 H4 H5 H6 HEADER HGROUP HR HTML ISINDEX ' +
    'LI MAIN MENU NAV NOFRAMES NOSCRIPT OL OUTPUT P PRE SECTION TABLE TBODY TD TFOOT TH ' +
    'THEAD TR UL'
  ).split(' '),
);

/** The content of the page as Markdown. */
export async function toMarkdown(source: PageSource, options: ClipOptions): Promise<string> {
  const doc = buildContentDocument(source, options);
  await embedImages(doc, options, source.url);
  turnDrawingsIntoImages(doc);

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    fence: '```',
  });
  turndown.remove('style'); // else the rules end up in the text
  keepTextAsText(turndown);
  keepCodeBlocksApart(doc);
  keepListsApart(doc, turndown);
  // The element itself, so that the sanitized content is not parsed again.
  const markdown = turndown
    .turndown(doc.body)
    // A "!" in front of a link would turn it into an image.
    .replaceAll('!' + LINK_START, '\\![')
    .replaceAll(LINK_START, '[')
    .replaceAll(SPAN_EDGE + SPAN_EDGE, ' ')
    .replaceAll(SPAN_EDGE, '');

  if (options.mustHaveContent && !markdown.trim()) throw new NoContentError('Nothing to see');
  if (!options.frontMatter) return markdown;
  return injectFrontMatter(markdown, {
    url: source.url,
    date: options.clippedAt,
    tags: options.tags ?? [],
  });
}

function turnDrawingsIntoImages(doc: Document): void {
  for (const svg of drawingsIn(doc)) {
    // One without content is a place that a script draws in. The text of code stays text.
    if (!svg.firstElementChild || svg.closest('code')) continue;
    const image = doc.createElement('img');
    image.setAttribute('src', drawingAsImage(svg));
    image.setAttribute('alt', descriptionOf(svg));
    svg.replaceWith(image);
    keepOnOwnLine(image);
  }
}

/** Puts an image into a paragraph unless it is in a line with text, or in a heading. */
function keepOnOwnLine(image: Element): void {
  let unit = image;
  while (unit.parentElement!.childNodes.length === 1 && !isBlock(unit.parentElement!))
    unit = unit.parentElement!;
  const parent = unit.parentElement!;
  if (/^(P|A|H[1-6])$/.test(parent.nodeName)) return;
  if (hasTextBeside(unit, 'previousSibling') || hasTextBeside(unit, 'nextSibling')) return;
  const paragraph = image.ownerDocument.createElement('p');
  unit.replaceWith(paragraph);
  paragraph.append(unit);
}

function hasTextBeside(node: Node, side: 'previousSibling' | 'nextSibling'): boolean {
  for (let next = node[side]; next; next = next[side]) {
    if (isBlock(next) || next.nodeName === 'BR') return false;
    if (next.nodeName !== 'svg' && next.textContent!.trim()) return true;
  }
  return false;
}

function isBlock(node: Node): boolean {
  return TURNDOWN_BLOCKS.has(node.nodeName);
}

// The page's text must not become HTML where the Markdown is shown. Turndown
// only escapes what is Markdown syntax, and not everywhere.
function keepTextAsText(turndown: TurndownService): void {
  const markdownSyntax = turndown.escape.bind(turndown);
  // Set on this instance. Code is not passed through here.
  turndown.escape = (text) =>
    markdownSyntax(text)
      // Tags, comments and autolinks. At the end of a node, the next one may go on.
      .replace(/<(?=[a-z/!?]|[^\s<>]*(?:@|$))/gi, '\\<')
      // Entities
      .replace(/&(?=#?\w+;|#?\w*$)/g, '\\&')
      // A code block that other code in a <pre> could close
      .replace(/^( {0,3})~(?=~?(?:~|$))/gm, '$1\\~')
      // A row such as "|-" under a line with "|" starts a table, which cuts code spans.
      .replace(/^([ \t|:]*)-(?=[ \t|:-]*$)/gm, '$1\\-');

  // Turndown's own rules for these do not use `escape`.
  const attribute = (el: Element, name: string) =>
    turndown.escape(
      // White space with a line break becomes one space: a blank line would end the link.
      (el.getAttribute(name) ?? '').replace(/\s+/g, (run) => (/[\r\n]/.test(run) ? ' ' : run)),
    );
  const target = (el: Element, name: string) => {
    const address = (el.getAttribute(name) ?? '')
      .replace(/[\s\p{Cc}<>`\\]/gu, (character) => encodeURIComponent(character))
      .replace(/&(?=#?\w+;)/g, '\\&')
      .replace(/[()]/g, '\\$&');
    const title = attribute(el, 'title').replace(/"/g, '\\"');
    return title ? `${address} "${title}"` : address;
  };

  turndown.addRule('link', {
    filter: (node) => node.nodeName === 'A' && !!node.getAttribute('href'),
    replacement: (content, node) =>
      `${LINK_START}${content}](${target(node as Element, 'href')})`,
  });
  turndown.addRule('image', {
    filter: 'img',
    replacement: (_content, node) => {
      const img = node as Element;
      return img.getAttribute('src') ? `![${attribute(img, 'alt')}](${target(img, 'src')})` : '';
    },
  });
  turndown.addRule('codeBlock', {
    // Also a <pre> without <code>, as highlighted code often is, unless it holds more than text.
    filter: (node) =>
      node.nodeName === 'PRE' &&
      (node.firstChild?.nodeName === 'CODE' ||
        !node.querySelector('a[href], img, pre, p, div, li, table')),
    replacement: (_content, node) => {
      const first = node.firstChild as Element | null;
      const element = first?.nodeName === 'CODE' ? first : (node as Element);
      element.querySelectorAll('br').forEach((br) => br.replaceWith('\n'));
      // A lone carriage return would end a list item, and the block with it.
      const code = element.textContent!.replace(/\r\n?/g, '\n').replace(/\n$/, '');
      const language = /language-([^\s`<&]+)/.exec(element.getAttribute('class') ?? '')?.[1] ?? '';
      // Not Math.max(...): a page can have more runs than a call takes arguments.
      const longest = (code.match(/`+/g) ?? ([] as string[])).reduce(
        (max, run) => Math.max(max, run.length),
        2,
      );
      const fence = '`'.repeat(longest + 1);
      return `\n\n${fence}${language}\n${code}\n${fence}\n\n`;
    },
  });
  // Two code spans that touch would pair their backticks differently.
  turndown.addRule('codeSpan', {
    filter: (node) =>
      node.nodeName === 'CODE' &&
      !(node.parentNode?.nodeName === 'PRE' && !node.previousSibling && !node.nextSibling),
    replacement: (content) => {
      const code = content.replaceAll(SPAN_EDGE, '').replace(/\r\n|[\r\n\u2028\u2029]/g, ' ');
      if (!code) return '';
      // Markdown strips one space from each end, so add one to keep what is there.
      const padded =
        code.startsWith('`') ||
        code.endsWith('`') ||
        (code.startsWith(' ') && code.endsWith(' ') && code.trim() !== '');
      const space = padded ? ' ' : '';
      const runs: string[] = code.match(/`+/g) ?? [];
      let delimiter = '`';
      while (runs.includes(delimiter)) delimiter += '`';
      return SPAN_EDGE + delimiter + space + code + space + delimiter + SPAN_EDGE;
    },
  });
}

// Turndown trims what inline elements hold, which would pull the fence of a code
// block into the line before it. So no inline element is left around a <pre>.
function keepCodeBlocksApart(doc: Document): void {
  doc.querySelectorAll('pre').forEach((pre) => {
    if (pre.closest('code')) return; // becomes part of the code span
    let ancestor = pre.parentElement;
    while (ancestor && ancestor !== doc.body) {
      const parent = ancestor.parentElement;
      if (!TURNDOWN_BLOCKS.has(ancestor.nodeName)) unwrap(ancestor);
      ancestor = parent;
    }
  });
}

// Not replaceWith(...childNodes): an element can have more children than a call takes arguments.
function unwrap(element: Element): void {
  while (element.firstChild) element.before(element.firstChild);
  element.remove();
}

// Where Markdown would read a list as more of the text before it, and code in the
// list as HTML, it gets blank lines around it.
function keepListsApart(doc: Document, turndown: TurndownService): void {
  doc.querySelectorAll('ol[start]').forEach((list) => {
    if (!/^\d{1,8}$/.test(list.getAttribute('start')!)) list.removeAttribute('start');
  });
  const apart = (content: string) => `\n\n${content}\n\n`;
  // An ordered list inside an item can only follow its text directly if it starts at 1.
  turndown.addRule('laterNumberedList', {
    filter: (node) =>
      node.nodeName === 'OL' &&
      node.parentNode?.nodeName === 'LI' &&
      (node.getAttribute('start') ?? '1') !== '1',
    replacement: apart,
  });
  // Turndown gives an item no line break in front, which only lists and items make up for.
  // Turndown's rules are among its options, which its types leave out.
  const { rules } = turndown.options as { rules?: Record<string, TurndownService.Rule> };
  const listItem = rules!.listItem!;
  turndown.addRule('strayListItem', {
    filter: (node) => {
      if (node.nodeName !== 'LI') return false;
      if (!/^[OU]L$/.test(node.parentNode!.nodeName)) return true;
      let before = node.previousSibling;
      while (before?.nodeType === Node.TEXT_NODE && !before.textContent!.trim())
        before = before.previousSibling;
      return !!before && before.nodeName !== 'LI';
    },
    replacement: (content, node, options) =>
      apart(listItem.replacement!(content, node, options)),
  });
}
