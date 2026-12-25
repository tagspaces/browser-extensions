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
import { injectFrontMatter } from './front-matter';
import { embedImages } from './images';
import type { ClipOptions, PageSource } from './types';

// Marks where code spans begin and end. Parsed HTML contains no NUL.
const SPAN_EDGE = '\0';

/** The content of the page as Markdown. */
export async function toMarkdown(source: PageSource, options: ClipOptions): Promise<string> {
  const doc = buildContentDocument(source, options);
  await embedImages(doc, options, source.url);

  const turndown = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    fence: '```',
  });
  turndown.remove('style'); // else the rules end up in the text
  keepTextAsText(turndown);
  tidyLists(doc, turndown);
  // The element itself, so that the sanitized content is not parsed again.
  const markdown = turndown
    .turndown(doc.body)
    .replaceAll(SPAN_EDGE + SPAN_EDGE, ' ')
    .replaceAll(SPAN_EDGE, '');

  if (!options.frontMatter) return markdown;
  return injectFrontMatter(markdown, {
    url: source.url,
    date: options.clippedAt,
    tags: options.tags ?? [],
  });
}

// The page's text must not become HTML where the Markdown is shown. Turndown
// only escapes what is Markdown syntax, and not everywhere.
function keepTextAsText(turndown: TurndownService): void {
  const markdownSyntax = turndown.escape.bind(turndown);
  // Set on this instance. Code is not passed through here.
  turndown.escape = (text) =>
    markdownSyntax(text)
      // Tags, comments and autolinks. At the end of a node, the next one may go on.
      .replace(/<(?=[a-z/!?]|[^\s<>]*@|$)/gi, '\\<')
      // Entities
      .replace(/&(?=#?\w+;|$)/g, '\\&')
      // A code block that other code in a <pre> could close
      .replace(/^( {0,3})~~~/gm, '$1\\~~~');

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
    replacement: (content, node) => `[${content}](${target(node as Element, 'href')})`,
  });
  turndown.addRule('image', {
    filter: 'img',
    replacement: (_content, node) => {
      const img = node as Element;
      return img.getAttribute('src') ? `![${attribute(img, 'alt')}](${target(img, 'src')})` : '';
    },
  });
  turndown.addRule('codeBlock', {
    filter: (node) => node.nodeName === 'PRE' && node.firstChild?.nodeName === 'CODE',
    replacement: (_content, node) => {
      const element = node.firstChild as Element;
      // A lone carriage return would end a list item, and the block with it.
      const code = element.textContent!.replace(/\r\n?/g, '\n').replace(/\n$/, '');
      const language = /language-([^\s`<&]+)/.exec(element.getAttribute('class') ?? '')?.[1] ?? '';
      const longest = Math.max(2, ...(code.match(/`+/g) ?? []).map((run) => run.length));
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
      const code = content.replaceAll(SPAN_EDGE, '').replace(/\r\n?|\n/g, ' ');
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

// An ordered list inside an item can only follow its text directly if it starts
// at 1. Otherwise it is read as more text, and code in it as HTML.
function tidyLists(doc: Document, turndown: TurndownService): void {
  doc.querySelectorAll('ol[start]').forEach((list) => {
    if (!/^\d{1,8}$/.test(list.getAttribute('start')!)) list.removeAttribute('start');
  });
  turndown.addRule('laterNumberedList', {
    filter: (node) =>
      node.nodeName === 'OL' &&
      node.parentNode?.nodeName === 'LI' &&
      (node.getAttribute('start') ?? '1') !== '1',
    replacement: (content) => `\n\n${content}\n\n`,
  });
}
