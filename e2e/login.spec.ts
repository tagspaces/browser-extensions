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

// A server that asks for a name and a password, and a tab that has them in its address.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { browser } from 'wxt/browser';
import { expect, test as base } from './fixture';
import { clickMenu, savedFiles, sendJob, sourceOf } from './helpers';
import images from './images.json' with { type: 'json' };

// In functions that run in the extension
declare const chrome: typeof browser;

// Long enough not to be in the text of a picture by chance
const [NAME, PASSWORD] = ['annabelle', 'pa55wort'];
const AUTHORIZATION = `Basic ${Buffer.from(`${NAME}:${PASSWORD}`).toString('base64')}`;
const SHELF = images['/images/shelf.png'];

/** Where a text has the name or the password in it. -1 if nowhere. */
const placeIn = (text: string) => text.search(new RegExp(`${NAME}|${PASSWORD}`));

/** The host of the server. */
const test = base.extend<{ host: string }>({
  // Playwright requires the braces.
  // eslint-disable-next-line no-empty-pattern
  host: async ({}, use) => {
    let host = '';
    const server = createServer((request, response) => {
      if (request.headers.authorization !== AUTHORIZATION)
        return response.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Test"' }).end();
      if (request.url!.endsWith('.png'))
        return response
          .writeHead(200, { 'Content-Type': 'image/png' })
          .end(Buffer.from(SHELF, 'base64'));
      const own = `http://${NAME}:${PASSWORD}@${host}`;
      return response.writeHead(200, { 'Content-Type': 'text/html' }).end(`
        ${request.url === '/docs/titled' ? '<title>A report</title>' : ''}
        <p>Text with <a href="next">a link</a> and <a href="${own}/other">another</a></p>
        <img src="shelf.png" alt="Shelf"><img src="small.png" srcset="${own}/large.png 2x" alt="Large">
        <form action="${own}/send"><button>Send</button></form>
        <svg width="600" height="400" viewBox="0 0 600 400">
          <a href="${own}/linked"><text y="50">2026</text></a><image href="${own}/part.png"></image>
        </svg>`);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    await use(host);
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  },
});

for (const path of ['titled', 'untitled'])
  test(`the name and the password in an address are in no file (${path})`, async ({
    context,
    worker,
    extensionPage,
    host,
  }) => {
    const page = await context.newPage();
    await page.goto(`http://${NAME}:${PASSWORD}@${host}/docs/${path}`);
    const source = await sourceOf(worker, page);
    // The tab still has them, else this would test nothing.
    const { url } = await worker.evaluate((id) => chrome.tabs.get(id), source.tabId);
    expect(url).toContain(`${NAME}:${PASSWORD}@`);

    const targetUrl = `http://${NAME}:${PASSWORD}@${host}/docs/next`;
    for (const request of [
      { action: 'html', source },
      { action: 'markdown', source },
      { action: 'bookmark', source },
      { action: 'linkBookmark', source: { ...source, targetUrl } },
    ] as const)
      expect(await sendJob(extensionPage, request)).toMatchObject({ ok: true });

    const files = await savedFiles(worker);
    for (const { name, content } of files) {
      expect(placeIn(name)).toBe(-1);
      const text = content.toString('latin1');
      expect(placeIn(text)).toBe(-1);
      // Drawings and pictures as well
      for (const [, data] of text.matchAll(/;base64,([\w+/=]+)/g))
        expect(placeIn(Buffer.from(data!, 'base64').toString('latin1'))).toBe(-1);
    }

    const [html, markdown, bookmark, link] = files.map(({ content }) => content.toString());
    const address = `http://${host}/docs/${path}`;
    expect(html).toContain(`data-sourceurl="${address}"`);
    expect(html).toContain(`<a href="http://${host}/docs/next">a link</a>`);
    expect(html).toContain(`<form action="http://${host}/send">`);
    expect(html!.split(`<img src="data:image/png;base64,${SHELF}"`)).toHaveLength(3);
    expect(markdown).toContain(`url: "${address}"\n`);
    expect(markdown).toContain(`[another](http://${host}/other)`);
    expect(markdown).toContain(`![Shelf](data:image/png;base64,${SHELF})`);
    expect(markdown).toContain(`![Large](data:image/png;base64,${SHELF})`);
    expect(bookmark).toContain(`<h1 dir="auto"><a href="${address}">`);
    expect(bookmark).toContain(`<p>${address}</p>`);
    expect(link).toContain(`<h1 dir="auto"><a href="http://${host}/docs/next">a link</a></h1>`);
  });

test('the window for a bookmark shows the address as it is saved', async ({ context, worker, host }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ contextMenuAskFirst: true }));
  const page = await context.newPage();
  await page.goto(`http://${NAME}:${PASSWORD}@${host}/docs/untitled`);
  const opened = context.waitForEvent('page', (each) => each.url().includes('/clipper.html'));
  await clickMenu(worker, page, 'page-bookmark');
  const window = await opened;
  await expect(window.locator('#previewAddress')).toHaveText(`http://${host}/docs/untitled`);
  await expect(window.locator('#title')).toHaveValue(`${host}/docs/untitled`);
});
