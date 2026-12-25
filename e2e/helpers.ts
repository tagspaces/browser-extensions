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

import { readFile } from 'node:fs/promises';
import type { Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import type { CapturedPage, ClipRequest, ClipSource, JobResult } from '../src/shared/types';

// In functions that run in the extension
declare const chrome: typeof browser;

interface DownloadCall {
  options: { url: string; filename: string; saveAs?: boolean };
  id?: number;
}
type Recorder = typeof globalThis & { downloadCalls: DownloadCall[] };

/** Must run before the first save. The `worker` fixture has done it. */
export async function recordDownloads(worker: Worker): Promise<void> {
  await worker.evaluate(() => {
    const calls: DownloadCall[] = ((globalThis as Recorder).downloadCalls = []);
    const download = chrome.downloads.download.bind(chrome.downloads);
    chrome.downloads.download = (async (options: DownloadCall['options']) => {
      const call: DownloadCall = { options };
      calls.push(call);
      return (call.id = await download(options));
    }) as typeof chrome.downloads.download;
  });
}

/**
 * Every file saved so far, in order, under the name the extension asked for.
 * The file itself has another one, as Playwright renames downloads.
 */
export async function savedFiles(
  worker: Worker,
): Promise<{ name: string; saveAs?: boolean; content: Buffer }[]> {
  const files = await worker.evaluate(async () => {
    const { downloadCalls } = globalThis as Recorder;
    const started = downloadCalls.filter(({ id }) => id !== undefined);
    return Promise.all(
      started.map(async ({ id, options: { filename, saveAs } }) => {
        const [item] = await chrome.downloads.search({ id });
        return { name: filename, saveAs, path: item!.filename };
      }),
    );
  });
  return Promise.all(
    files.map(async ({ path, ...file }) => ({ ...file, content: await readFile(path) })),
  );
}

/** Sends a job from an open page of the extension, as the popup does. */
export function sendJob(extensionPage: Page, request: ClipRequest): Promise<JobResult> {
  return extensionPage.evaluate(
    (job) => chrome.runtime.sendMessage({ target: 'background', type: 'run', request: job }),
    request,
  );
}

/** Puts a page into the workspace, as the popup does, and returns its ID there. */
export function holdPage(extensionPage: Page, page: CapturedPage): Promise<string> {
  return extensionPage.evaluate(async (captured) => {
    await chrome.runtime.sendMessage({ target: 'background', type: 'open-workspace' });
    const answer = await chrome.runtime.sendMessage({
      target: 'workspace',
      type: 'piece',
      call: crypto.randomUUID(),
      piece: 0,
      pieces: 1,
      text: JSON.stringify({ method: 'putPage', args: [captured] }),
    });
    return JSON.parse(answer.text).value;
  }, page);
}

/** The tab of a page, as the source of a job. No two tabs may have the same address. */
export async function sourceOf(worker: Worker, page: Page): Promise<ClipSource> {
  const tabs = await worker.evaluate(async (url) => {
    const all = await chrome.tabs.query({});
    return all.filter((tab) => tab.url === url).map(({ id, windowId }) => ({ id, windowId }));
  }, page.url());
  if (tabs.length !== 1) throw new Error(`${tabs.length} tabs show ${page.url()}`);
  return { tabId: tabs[0]!.id!, windowId: tabs[0]!.windowId };
}

/** Whether the hidden page is open, and what the extension keeps in session storage. */
export function leftBehind(worker: Worker): Promise<{ hiddenPages: number; session: object }> {
  return worker.evaluate(async () => ({
    hiddenPages: (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'] })).length,
    session: await chrome.storage.session.get(),
  }));
}
