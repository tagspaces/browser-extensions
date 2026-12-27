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

import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import {
  test as base,
  chromium,
  type BrowserContext,
  type LaunchOptions,
  type Page,
  type Worker,
} from '@playwright/test';
import images from './images.json' with { type: 'json' };
import { recordDownloads, showButton } from './helpers';

const EXTENSION = path.resolve('build/chrome-e2e');
const PAGES = path.resolve('e2e/pages');
/** The program of the browser to test in. By default the one of Playwright. */
export const PROGRAM = process.env.CLIPPER_BROWSER || chromium.executablePath();

interface Site {
  /** The address of a file in e2e/pages. */
  url(page: string): string;
  /** Its content as the server sends it. */
  html(page: string): Promise<string>;
  /** The paths of all requests that came from elsewhere, as from the extension. */
  requests: string[];
}

interface Fixtures {
  /** The folder for the browser's profile. By default a temporary one. */
  profile: string;
  /** Pixels of the screen for each CSS pixel. Pages have the size of the window unless it is 1. */
  scale: number;
  /** A browser with the extension. Downloads go to a temporary folder. */
  context: BrowserContext;
  /** The extension's background. It records downloads for `savedFiles`. */
  worker: Worker;
  /** An open page of the extension, for `sendJob`. */
  extensionPage: Page;
}

/**
 * Starts a browser with the extension. The caller has to close it. No test may start one in
 * another way: this one never has a window, so its clipboard is not that of the computer.
 */
export function openBrowser(
  profile: string,
  scale = 1,
  options: Omit<LaunchOptions, 'args' | 'headless'> = {},
): Promise<BrowserContext> {
  if (!existsSync(EXTENSION)) throw new Error('Run "npm run build:e2e" first.');
  return chromium.launchPersistentContext(profile, {
    // By the channel, Playwright chooses the complete browser, not the one without extensions.
    ...(process.env.CLIPPER_BROWSER ? { executablePath: PROGRAM } : { channel: 'chromium' }),
    ...options,
    headless: true,
    // With a size for pages, Playwright only pretends to have another scale. Pictures
    // from captureVisibleTab do not have it then.
    ...(scale !== 1 && { viewport: null }),
    args: [
      // Playwright leaves out its own one with --debug or PWDEBUG, whatever `headless` says.
      '--headless',
      `--disable-extensions-except=${EXTENSION}`,
      `--load-extension=${EXTENSION}`,
      `--force-device-scale-factor=${scale}`,
    ],
  });
}

export const test = base.extend<Fixtures, { site: Site }>({
  site: [
    // Playwright requires the braces.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      let host = '';
      const requests: string[] = [];
      // The sample pages have PORT where the port belongs.
      const html = async (page: string) =>
        (await readFile(path.join(PAGES, page), 'utf8')).replaceAll('127.0.0.1:PORT', host);
      const server = createServer((request, response) => {
        const { pathname } = new URL(request.url!, 'http://127.0.0.1');
        if (request.headers['sec-fetch-site'] !== 'same-origin') requests.push(pathname);
        const image = (images as Record<string, string>)[pathname];
        const send = (status: number, type: string, content: string | Buffer) =>
          response.writeHead(status, { 'Content-Type': type }).end(content);
        if (image) send(200, 'image/png', Buffer.from(image, 'base64'));
        else
          html(path.basename(pathname)).then(
            (content) => send(200, 'text/html; charset=utf-8', content),
            () => send(404, 'text/html', '<h1>Not found</h1>'),
          );
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
      await use({ url: (page) => `http://${host}/${page}`, html, requests });
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
    { scope: 'worker' },
  ],

  // Playwright deletes the profile it makes for an empty path.
  profile: ['', { option: true }],
  scale: [1, { option: true }],

  context: async ({ profile, scale }, use) => {
    const context = await openBrowser(profile, scale);
    await use(context);
    await context.close();
  },

  worker: async ({ context }, use) => {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await recordDownloads(worker);
    await showButton(worker, true);
    await use(worker);
  },

  extensionPage: async ({ context, worker }, use) => {
    const page = await context.newPage();
    await page.goto(new URL('/options.html', worker.url()).href);
    await use(page);
  },
});

export const expect = test.expect;
