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

/* global Buffer, console, URL */

// Serves the pages that RELEASE-CHECKLIST.md needs: node e2e/release-pages.mjs
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';

const PORT = 8123;
const PICTURES = 32;

/** A picture of 3.6 MB. As it is noise, no format makes it smaller. */
function makePicture() {
  const [width, height] = [1200, 1000];
  const pixels = randomBytes(width * height * 3);
  const head = Buffer.alloc(54);
  head.write('BM');
  head.writeUInt32LE(head.length + pixels.length, 2);
  head.writeUInt32LE(head.length, 10);
  head.writeUInt32LE(40, 14);
  head.writeInt32LE(width, 18);
  head.writeInt32LE(height, 22);
  head.writeUInt16LE(1, 26);
  head.writeUInt16LE(24, 28);
  return Buffer.concat([head, pixels]);
}

const page = (title, body) =>
  `<!DOCTYPE html><meta charset="utf-8"><title>${title}</title><body style="margin:0"><h1>${title}</h1>${body}`;
const text = '<p>' + 'A sentence, so that there is an article to read. '.repeat(20) + '</p>';
const picture = (name, host = '') =>
  `<p><img src="${host}/${name}.bmp" width="300" alt="${name}"></p>`;

const PAGES = {
  '/large': () =>
    page(
      'Large page',
      text + Array.from({ length: PICTURES }, (_, index) => picture(`picture-${index + 1}`)).join(''),
    ),
  // Exactly 60,000 pixels, with a number at every 1,000
  '/tall': () =>
    page(
      'Tall page',
      `<style>h1 { position: absolute; margin: 0 }</style><div style="height:60000px">${Array.from(
        { length: 60 },
        (_, index) => `<div style="height:1000px;background:hsl(${index * 47} 70% 80%)"><br><br><br>${index * 1000}</div>`,
      ).join('')}</div>`,
    ),
  // For the browser, this is another website.
  '/other': () => page('Picture from elsewhere', text + picture('other', `http://localhost:${PORT}`)),
  '/normal': () => page('Normal window', text + picture('cookie-test')),
  '/private': () => page('Private window', text + picture('cookie-test')),
};

createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://localhost');
  if (pathname.endsWith('.bmp')) {
    if (pathname.startsWith('/cookie-test'))
      console.log(`Picture loaded with the cookie: ${request.headers.cookie ?? 'none'}`);
    response.writeHead(200, { 'Content-Type': 'image/bmp', 'Cache-Control': 'no-store' });
    response.end(makePicture());
    return;
  }
  const content = PAGES[pathname]?.();
  const cookie = /^\/(normal|private)$/.exec(pathname)?.[1];
  response.writeHead(content ? 200 : 404, {
    'Content-Type': 'text/html',
    ...(cookie && { 'Set-Cookie': `window=${cookie}` }),
  });
  response.end(content ?? 'Not found');
}).listen(PORT, '127.0.0.1', () => {
  for (const path of Object.keys(PAGES)) console.log(`http://127.0.0.1:${PORT}${path}`);
});
