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

// Page conversion for the extension and other TagSpaces apps.
export { toHtmlBookmark } from './bookmark';
export { buildFileName, dropExtension, isSafeName, parseTags } from './file-name';
export { injectFrontMatter } from './front-matter';
export { extractPageTags, geoTagFromUrl } from './page-tags';
export { largestImageUrl } from './images';
export { inspectPage } from './inspect';
export { withoutLogin } from './logins';
export { toHtml } from './to-html';
export { toMarkdown } from './to-markdown';
export { NoContentError } from './types';
export type { ClipOptions, ContentChoice, PageInspection, PageSource } from './types';
