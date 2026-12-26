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

// Tests in which the browser writes the files itself, as it does for users. In the others,
// Playwright takes the place of that part, so what goes wrong there stays unseen.
import { mkdir, mkdtemp, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { BrowserContext, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import { openBrowser, test as base } from './fixture';

// In functions that run in the browser
declare const chrome: typeof browser & {
  settingsPrivate: { getPref(key: string): Promise<{ value: unknown }> };
};

export const test = base.extend<{ downloads: string }>({
  /** The folder in the place of Downloads. */
  // Playwright requires the braces.
  // eslint-disable-next-line no-empty-pattern
  downloads: async ({}, use) => {
    // The browser gives paths without links in them.
    const root = await realpath(await mkdtemp(path.join(tmpdir(), 'clipper-files-')));
    const folder = path.join(root, 'Downloads');
    await mkdir(folder);
    await use(folder);
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  },

  context: async ({ downloads }, use) => {
    const context = await openWithFolder(path.join(downloads, '../profile'), downloads);
    await use(context);
    await context.close();
  },
});

export const expect = test.expect;

/** Starts a browser whose Downloads are in `folder`. Nobody else may have started it. */
async function openWithFolder(profile: string, folder: string): Promise<BrowserContext> {
  await mkdir(path.join(profile, 'Default'), { recursive: true });
  const download = { default_directory: folder, prompt_for_download: false };
  await writeFile(path.join(profile, 'Default/Preferences'), JSON.stringify({ download }));
  const context = await openBrowser(profile);
  try {
    await expectFolder(context, folder);
  } catch (error) {
    await context.close();
    throw error;
  }
  return context;
}

/** Turns Playwright's handling off, and fails unless files go to `folder` then. */
async function expectFolder(context: BrowserContext, folder: string): Promise<void> {
  const page = await context.newPage();
  // Asked first: the user's own Downloads must not get even one file.
  await page.goto('chrome://settings');
  const known = await page.evaluate(() => chrome.settingsPrivate.getPref('download.default_directory'));
  if (known.value !== folder) throw new Error(`Files would go to ${known.value}`);
  const session = await context.newCDPSession(page);
  await session.send('Browser.setDownloadBehavior', { behavior: 'default' });
  const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const landed = await tryDownload(worker);
  if (path.dirname(landed) !== folder) throw new Error(`A file went to ${landed}`);
  await page.close();
}

/** Downloads a file, deletes it, and returns where it was. */
function tryDownload(worker: Worker): Promise<string> {
  return worker.evaluate(async () => {
    const id = await chrome.downloads.download({ url: 'data:,try', filename: 'try.txt' });
    let [item] = await chrome.downloads.search({ id });
    while (item!.state === 'in_progress') {
      await new Promise((resolve) => setTimeout(resolve, 20));
      [item] = await chrome.downloads.search({ id });
    }
    if (item!.state === 'complete') await chrome.downloads.removeFile(id);
    await chrome.downloads.erase({ id });
    return item!.filename;
  });
}

/** All files in a folder and the folders in it, by name. Also those not finished yet. */
export async function filesIn(folder: string): Promise<string[]> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)))
    .sort();
}
