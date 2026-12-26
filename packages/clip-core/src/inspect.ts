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

import { isProbablyReaderable } from '@mozilla/readability';
import { findArticle } from './article';
import { buildContentDocument, pageTitle, parseHtml } from './document';
import { titleWithoutLogin } from './logins';
import { extractPageTags, geoTagFromUrl } from './page-tags';
import type { PageInspection, PageSource } from './types';

/** What can be said about a page before saving it. */
export function inspectPage(source: PageSource): PageInspection {
  const doc = buildContentDocument(source, { content: 'full' });
  // Only the title is used here, which no address is part of.
  const articleTitle = source.selectionHtml ? '' : findArticle(doc, source.url)?.title;
  const geoTag = geoTagFromUrl(source.url);
  return {
    readable: isProbablyReaderable(doc),
    title: titleWithoutLogin(articleTitle || pageTitle(source)),
    // From the raw page: sanitizing removes the places tags are read from.
    tags: extractPageTags(parseHtml(source.html)),
    ...(geoTag && { geoTag }),
  };
}
