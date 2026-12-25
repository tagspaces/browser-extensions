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

// What browsers can show. The type comes from the web, so it is never used as it is.
const EXTENSIONS: Record<string, string> = {
  'image/apng': 'png',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/jxl': 'jxl',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/tiff': 'tif',
  'image/vnd.microsoft.icon': 'ico',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
  'image/x-ms-bmp': 'bmp',
  'image/x-png': 'png',
};

// The first bytes, one character each
const BEGINNINGS: [RegExp, string][] = [
  [/^\x89PNG\r\n/, 'image/png'],
  [/^\xff\xd8\xff/, 'image/jpeg'],
  [/^GIF8[79]a/, 'image/gif'],
  [/^RIFF[^]{4}WEBP/, 'image/webp'],
  // The brand of the file, or one that it is compatible with
  [/^[^]{4}ftyp(avi[fs]|[^]{8}([^]{4}){0,8}avi[fs])/, 'image/avif'],
  // Two letters alone could begin any text. The four bytes are reserved.
  [/^BM[^]{4}\0{4}/, 'image/bmp'],
  // eslint-disable-next-line no-control-regex -- it is a byte
  [/^\0\0\x01\0/, 'image/x-icon'],
  // Only if nothing else comes first: web pages contain them too.
  [
    /^(\xef\xbb\xbf)?\s*(<\?xml[^>]*>\s*)?(<!--((?!-->)[^])*-->\s*)*(<!DOCTYPE svg[^>]*>\s*)?<svg[\s/>]/,
    'image/svg+xml',
  ],
];
/** This much of a file is looked at. */
export const BEGINNING_LENGTH = 4096;
// A page can start with a drawing, so for these its first bytes don't make it an SVG.
const WEB_PAGES = ['text/html', 'application/xhtml+xml'];

/**
 * The format of an image by its first bytes, or by the type it came with if they say
 * nothing: servers are often wrong. Undefined for anything that is no image.
 */
export async function imageFormat(
  content: Blob,
): Promise<{ mime: string; extension: string } | undefined> {
  const type = content.type.split(';')[0]!.trim().toLowerCase();
  const found = await recognize(content);
  const mime = found === 'image/svg+xml' && WEB_PAGES.includes(type) ? type : (found ?? type);
  if (!Object.hasOwn(EXTENSIONS, mime)) return undefined;
  return { mime, extension: EXTENSIONS[mime]! };
}

async function recognize(content: Blob): Promise<string | undefined> {
  const bytes = new Uint8Array(await content.slice(0, BEGINNING_LENGTH).arrayBuffer());
  const text = String.fromCharCode(...bytes);
  return BEGINNINGS.find(([beginning]) => beginning.test(text))?.[1];
}
