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

// This tool recorded 4.1.7 (commit e85e6ef) into tests/recordings/. It can't
// run in this tree, because it builds the old webpack extension, which has since
// moved to legacy/. To record again, export that commit into an empty folder,
// copy e2e/pages/, e2e/images.json and this file into it, then run `npm ci` and
// `node tools/record-legacy.mjs` there.
//
// It saves every page in e2e/pages/ with the 4.1.7 popup, using the default
// settings. The only images are those in e2e/images.json, each a different color,
// at the addresses a browser resolves the pages' images to. Everything else is a
// 404, as on a real server. In the output the server's port is written as PORT
// and every ISO timestamp as TIME.

import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import images from '../e2e/images.json' with { type: 'json' };

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extension = path.join(root, 'build/chrome');
const recordings = path.join(root, 'tests/recordings');

// Returned instead of a real screenshot. A GIF, so it can't be mistaken for IMAGE.
const SCREENSHOT = 'data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==';

const PAGES = {
  article: '/article.html',
  plain: '/plain.html',
  selection: '/selection.html',
  map: '/maps/@48.1401285,11.5732137,15z',
  responsive: '/responsive.html',
  'non-latin': '/non-latin.html',
};

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url, 'http://127.0.0.1');
  if (Object.hasOwn(images, pathname)) {
    response
      .writeHead(200, { 'Content-Type': 'image/png' })
      .end(Buffer.from(images[pathname], 'base64'));
    return;
  }
  const name = Object.keys(PAGES).find((page) => PAGES[page] === pathname);
  if (!name) {
    response.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>Not found</h1>');
    return;
  }
  const html = await readFile(path.join(root, 'e2e/pages', `${name}.html`), 'utf8');
  response
    .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    .end(html.replaceAll('PORT', String(server.address().port)));
});

/** Runs in the popup before its own scripts. */
function fakePopupApis({ tab, screenshot }) {
  chrome.tabs.query = () => Promise.resolve([tab]);
  chrome.tabs.captureVisibleTab = (windowId, options, callback) =>
    callback ? callback(screenshot) : Promise.resolve(screenshot);
  window.__saved = [];
  const saveAs = (blob, fileName) => {
    window.__saved.push(blob.text().then((content) => ({ fileName, content })));
  };
  // FileSaver assigns window.saveAs when it loads; ignore that.
  Object.defineProperty(window, 'saveAs', { get: () => saveAs, set: () => {} });
}

async function openPopup(context, extensionId, tab) {
  const popup = await context.newPage();
  popup.on('dialog', (dialog) => {
    throw new Error(`Popup alert: ${dialog.message()}`);
  });
  await popup.addInitScript(fakePopupApis, { tab, screenshot: SCREENSHOT });
  await popup.goto(`chrome-extension://${extensionId}/popup.html`);
  await popup.waitForFunction(
    () => document.getElementById('preview').contentDocument.body.childNodes.length > 0,
  );
  return popup;
}

async function save(popup, button) {
  await popup.click(button);
  await popup.waitForFunction(() => window.__saved.length === 1);
  return popup.evaluate(() => window.__saved[0]);
}

async function record(context, extensionId, worker, name, url) {
  const page = await context.newPage();
  await page.goto(url);
  if (name === 'selection') {
    await page.evaluate(() => getSelection().selectAllChildren(document.getElementById('pick')));
  }
  const tab = await worker.evaluate(async (address) => {
    const tabs = await chrome.tabs.query({});
    return tabs.find((candidate) => candidate.url === address);
  }, page.url());

  const recording = { page: name, url: page.url(), title: '', tags: '', saves: [] };
  const modes = { default: null, full: '#fullPreview', markdown: '#markdownPreview' };
  for (const [mode, previewButton] of Object.entries(modes)) {
    const popup = await openPopup(context, extensionId, tab);
    if (mode === 'default') {
      recording.title = await popup.inputValue('#title');
      recording.tags = await popup.inputValue('#tags');
    }
    if (previewButton) await popup.click(previewButton);
    recording.saves.push({ mode, ...(await save(popup, '#saveWholePageAsHtml')) });
    await popup.close();
  }
  const popup = await openPopup(context, extensionId, tab);
  recording.bookmark = await save(popup, '#saveAsBookmark');
  await popup.close();
  await page.close();
  return recording;
}

execFileSync('npx', ['webpack'], {
  cwd: root,
  env: { ...process.env, TARGET: 'chrome' },
  stdio: 'inherit',
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const host = `127.0.0.1:${server.address().port}`;
const context = await chromium.launchPersistentContext('', {
  channel: 'chromium',
  headless: true,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
try {
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const extensionId = new URL(worker.url()).host;
  await mkdir(recordings, { recursive: true });
  for (const [name, pathname] of Object.entries(PAGES)) {
    const recording = await record(context, extensionId, worker, name, `http://${host}${pathname}`);
    const text = JSON.stringify(recording, null, 2)
      .replaceAll(host, '127.0.0.1:PORT')
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, 'TIME');
    await writeFile(path.join(recordings, `${name}.json`), `${text}\n`);
    console.log(`recorded ${name}`);
  }
} finally {
  await context.close();
  server.close();
}
