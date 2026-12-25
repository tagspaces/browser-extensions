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

import { browser } from 'wxt/browser';
import { toBase64 } from '../shared/base64';
import { ClipError, type ClipSource } from '../shared/types';
import type { ReadyFile, Workspace } from '../workspace/workspace';
import { classifyPageError } from './access';

// A file that could not be read is captured again. The second attempt has always worked.
const ATTEMPTS = 5;

/** The page with everything in it as one file, in Chrome. */
export async function captureMhtml(
  { tabId }: ClipSource,
  workspace: Workspace,
): Promise<ReadyFile> {
  for (let attempt = 1; ; attempt++)
    try {
      const base64 = await readMhtml(tabId);
      return await workspace.putFile({ base64, mime: '', extension: 'mhtml' });
    } catch (error) {
      if (!(error instanceof DOMException) || attempt === ATTEMPTS) throw error;
    }
}

/**
 * Chrome writes a temporary file and deletes it right after calling back, often
 * too early in a background that has just started. So reading has to begin in
 * the callback: with a promise it came too late in 34 of 40 tries, instead of 6.
 */
function readMhtml(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    browser.pageCapture.saveAsMHTML({ tabId }, (mhtml) => {
      if (mhtml) return void toBase64(mhtml).then(resolve, reject);
      const refusal = new Error(browser.runtime.lastError?.message);
      void refused(tabId, refusal).then(reject, reject);
    });
  });
}

/** The error for a page that can't be accessed. */
async function refused(tabId: number, error: unknown): Promise<ClipError> {
  const { url = '' } = await browser.tabs.get(tabId);
  return new ClipError(await classifyPageError(url, error), error);
}

type PdfStatus = 'saved' | 'replaced' | 'canceled' | 'not_saved' | 'not_replaced';
// Only in Firefox, so WXT's types do not have it.
const pdfTabs = browser.tabs as unknown as { saveAsPDF(settings: object): Promise<PdfStatus> };

/** Opens Firefox's own window for saving the page as a PDF. */
export async function savePdf(
  { tabId }: ClipSource,
  fileName: string,
): Promise<'saved' | 'cancelled'> {
  // Firefox prints the active tab of the front window, and no other.
  const { windowId } = await browser.tabs.get(tabId);
  await browser.windows.update(windowId, { focused: true });
  await browser.tabs.update(tabId, { active: true });

  // It suggests the page's title as the file name.
  let title: string;
  try {
    title = await swapTitle(tabId, fileName);
  } catch (error) {
    throw await refused(tabId, error);
  }
  let status: PdfStatus;
  try {
    status = await pdfTabs.saveAsPDF({});
  } catch (error) {
    throw new ClipError('pdfFailed', error);
  } finally {
    // The tab may have been closed, which is no reason to fail.
    await swapTitle(tabId, title).catch(() => {});
  }
  if (status === 'canceled') return 'cancelled';
  if (status === 'saved' || status === 'replaced') return 'saved';
  throw new ClipError('pdfFailed', new Error(`Firefox reports ${status}`));
}

/** Changes the title of the page and returns the old one. */
async function swapTitle(tabId: number, title: string): Promise<string> {
  const [injected] = await browser.scripting.executeScript({
    target: { tabId },
    func: (next: string) => {
      const previous = document.title;
      document.title = next;
      return previous;
    },
    args: [title],
  });
  return injected?.result ?? '';
}
