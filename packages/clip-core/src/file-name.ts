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

import { titleWithoutLogin } from './logins';

const MAX_BYTES = 240;
// A long title is cut down to this before any tag is dropped.
const MIN_TITLE_BYTES = 40;
const MIN_TAG_LENGTH = 2;
// Windows and Chrome reserve these names, also when something follows after a dot.
const RESERVED_NAME = /^(con|prn|aux|nul|clock\$|com[1-9]|lpt[1-9])(?=\.|$)/i;

// Chrome or Firefox also refuse these as the name of a folder.
const REFUSED_FOLDER =
  /~$|\.(lnk|local|url|scf|desktop|\{[^.]*\})$|^(desktop\.ini|thumbs\.db)$/i;

// macOS refuses 32 marks on a letter, where some count twice. No language needs 10.
const TOO_MANY_MARKS = /(\p{M}{10})\p{M}+/gu;

// What the title of a page or the name of an image can end with. Not every ending is one of
// a file, as in "Release 5.0" or "Node.js".
const FILE_TYPE = new RegExp(
  '\\.(' +
    'html?|xhtml|mhtml?|php|aspx?|jsp|' +
    'apng|avif|bmp|gif|hei[cf]|ico|jfif|jpe?g|jxl|png|svg|tiff?|webp|' +
    'pdf|docx?|xlsx?|pptx?|od[tsp]|rtf|epub|txt|csv|md' +
    ')$',
  'i',
);

const encoder = new TextEncoder();
const byteLength = (text: string) => encoder.encode(text).length;

export function parseTags(text: string): string[] {
  return text
    .split(',')
    .map((tag) => tag.trim())
    // An ideograph is a whole word on its own.
    .filter((tag) => tag.length >= MIN_TAG_LENGTH || /\p{Ideographic}/u.test(tag));
}

export function buildFileName(parts: {
  title: string;
  tags: string[];
  extension: string;
}): string {
  const tags = parts.tags.map((tag) => cleanCharacters(tag).trim()).filter(Boolean);
  const suffix = () => `${tags.length ? ` [${tags.join(' ')}]` : ''}.${parts.extension}`;
  const room = Math.max(MIN_TITLE_BYTES, MAX_BYTES - byteLength(suffix()));
  // Marked again after shortening, which can cut a title down to a reserved name.
  // The first mark is counted in the length, so the result still fits.
  const given = withoutEnding(titleWithoutLogin(parts.title), parts.extension);
  const title = markReserved(truncate(markReserved(cleanTitle(given)), room));
  while (tags.length && byteLength(title + suffix()) > MAX_BYTES) tags.pop();
  return title + suffix();
}

/** Titles such as "report.pdf" or "film.mp4" would otherwise end up with two extensions. */
function withoutEnding(title: string, extension: string): string {
  const dot = title.lastIndexOf('.');
  // After a space, it is a word, as in "How to open .docx".
  if (!/[^\s.]/.test(title.charAt(dot - 1))) return title;
  const name = title.slice(0, dot);
  const isSame = title.slice(dot + 1).toLowerCase() === extension.toLowerCase();
  return isSame ? name : dropExtension(title);
}

/** Without the ending of a page, an image or a document. Any other ending stays. */
export function dropExtension(name: string): string {
  return name.replace(FILE_TYPE, '');
}

/** Whether a folder can have exactly this name. */
export function isSafeName(name: string): boolean {
  return (
    name !== '' &&
    byteLength(name) <= MAX_BYTES &&
    trimName(cleanCharacters(name)) === name &&
    markReserved(name) === name &&
    !REFUSED_FOLDER.test(name)
  );
}

// Removes what a browser's download function or a file system rejects.
function cleanCharacters(text: string): string {
  return text
    // Firefox takes no other space than the ordinary one and the ideographic one.
    .replace(/[\u00a0\u1680\u2000-\u200a\u202f\u205f]/g, ' ')
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029]+/g, ' ')
    // macOS refuses characters that Unicode has no meaning for (Cn).
    .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Cn}]/gu, '')
    .replace(TOO_MANY_MARKS, '$1')
    .replace(/[/\\?%*:|"<>]/g, '-');
}

function cleanTitle(title: string): string {
  return trimName(cleanCharacters(title)) || 'untitled';
}

// A name can't start with a space, a dot or ~, or end with a space or a dot.
function trimName(name: string): string {
  return trimEnd(name.replace(/^[\s.~]+/, ''));
}

function markReserved(name: string): string {
  return name.replace(RESERVED_NAME, '$1_');
}

function trimEnd(text: string): string {
  return text.replace(/[\s.]+$/, '');
}

function truncate(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  let result = '';
  let size = 0;
  for (const character of text) {
    size += byteLength(character);
    if (size > maxBytes) break;
    result += character;
  }
  return trimEnd(result);
}
