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

/** The content of a .url bookmark file. */
export function toUrlShortcut({ url, screenshot }: { url: string; screenshot?: string }): string {
  // A line break in the address would add entries to the file.
  const comment = screenshot ? `COMMENT=${screenshot}\r\n` : '';
  return `[InternetShortcut]\r\nURL=${url.replace(/[\r\n]/g, '')}\r\n${comment}`;
}

// What a click on a bookmark may open. Anything else could be a script.
const LINKED_PROTOCOLS = ['http:', 'https:', 'file:', 'ftp:'];

/**
 * A bookmark as a small HTML file, for browsers that can't save .url files. It
 * describes itself in the same attributes as the pages of `toHtml`.
 */
export function toHtmlBookmark(bookmark: {
  title: string;
  url: string;
  createdWith: string;
  /** ISO timestamp. */
  clippedAt: string;
  /** A `data:` URL. */
  screenshot?: string;
}): string {
  const { url, screenshot, createdWith, clippedAt } = bookmark;
  const title = escapeHtml(bookmark.title.trim() || url);
  const address = escapeHtml(url);
  const target = linkTarget(url);
  const link = (html: string) =>
    target ? `<a href="${escapeHtml(target)}">${html}</a>` : html;
  // Twice in the file, as only a script could show the picture that is in the attribute.
  const picture = screenshot && escapeHtml(screenshot);
  const metadata = [
    `data-createdwith="${escapeHtml(createdWith)}"`,
    `data-sourceurl="${address}"`,
    `data-scrappedon="${escapeHtml(clippedAt)}"`,
    ...(picture ? [`data-screenshot="${picture}"`] : []),
  ];
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<title>${title}</title>
<style>
body { font-family: sans-serif; overflow-wrap: anywhere; }
img { max-width: 100%; height: auto; }
</style>
</head>
<body ${metadata.join(' ')}>
<h1 dir="auto">${link(title)}</h1>
<p>${address}</p>
${picture ? `${link(`<img src="${picture}" alt="${title}">`)}\n` : ''}</body>
</html>
`;
}

/** What was checked is also what is linked, not the text it was read from. */
function linkTarget(url: string): string | undefined {
  try {
    const { protocol, href } = new URL(url);
    return LINKED_PROTOCOLS.includes(protocol) ? href : undefined;
  } catch {
    return undefined;
  }
}

/** For text and for attributes in double quotes. */
function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}
