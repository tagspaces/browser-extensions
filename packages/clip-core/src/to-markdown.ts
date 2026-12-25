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
  // The element itself, so that the sanitized content is not parsed again.
  const markdown = turndown.turndown(doc.body);

  if (!options.frontMatter) return markdown;
  return injectFrontMatter(markdown, {
    url: source.url,
    date: options.clippedAt,
    tags: options.tags ?? [],
  });
}
