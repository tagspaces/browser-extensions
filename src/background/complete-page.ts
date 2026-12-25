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
import { ClipError } from '../shared/types';
import type { ReadyFile, Workspace } from '../workspace/workspace';
import { classifyPageError } from './access';
import { expectPage } from './page-reader';

// A file that was deleted too early is captured again. The second attempt has always worked.
const ATTEMPTS = 5;
// Chrome never answers for a tab that has crashed.
const CAPTURE_LIMIT = 120_000;
// Reading failed from about 390 MB on, and worked with 300 MB.
const LARGE = 300 * 1024 * 1024;

/**
 * The page with everything in it as one file, in Chrome. Chrome captures whatever
 * the tab shows, so that has to be the page at `url` before and after.
 */
export async function captureMhtml(
  tabId: number,
  url: string,
  workspace: Workspace,
): Promise<ReadyFile> {
  for (let attempt = 1; ; attempt++) {
    await expectPage(tabId, url);
    try {
      const base64 = await readMhtml(tabId);
      await expectPage(tabId, url);
      return await workspace.putFile({ base64, mime: '', extension: 'mhtml' });
    } catch (error) {
      if (wasDeleted(error) && attempt < ATTEMPTS) continue;
      // If the tab went on, that is the reason.
      await expectPage(tabId, url);
      throw new ClipError(await classifyPageError(url, error, 'captureFailed'), error);
    }
  }
}

/**
 * Chrome writes a temporary file and deletes it right after calling back, often
 * too early in a background that has just started. So reading has to begin in
 * the callback: with a promise it came too late in 34 of 40 tries, instead of 6.
 */
function readMhtml(tabId: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new ClipError('captureFailed', new Error('Chrome does not answer'))),
      CAPTURE_LIMIT,
    );
    browser.pageCapture.saveAsMHTML({ tabId }, (mhtml) => {
      clearTimeout(timer);
      if (mhtml) readCapture(mhtml).then(resolve, reject);
      else reject(new Error(browser.runtime.lastError?.message));
    });
  });
}

/** Chrome mostly reports the first error, and the second in about 1 of 60 captures under load. */
const wasDeleted = (error: unknown) =>
  error instanceof DOMException && ['NotFoundError', 'NotReadableError'].includes(error.name);

async function readCapture(mhtml: Blob): Promise<string> {
  const base64 = await toBase64(mhtml).catch((error: DOMException) => {
    if (error.name === 'NotReadableError' && mhtml.size > LARGE)
      throw new ClipError('tooLarge', error);
    throw error;
  });
  // Chrome reports no error if the text gets too long.
  if (!base64 && mhtml.size) throw new ClipError('tooLarge');
  return base64;
}

type PdfStatus = 'saved' | 'replaced' | 'canceled' | 'not_saved' | 'not_replaced';
// Only in Firefox, so WXT's types do not have it.
const pdfTabs = browser.tabs as unknown as {
  saveAsPDF(settings: { toFileName: string }): Promise<PdfStatus>;
};

/** Opens Firefox's own window for saving the page at `url` as a PDF. */
export async function savePdf(
  tabId: number,
  url: string,
  fileName: string,
): Promise<'saved' | 'cancelled'> {
  const { windowId } = await expectPage(tabId, url);
  await browser.windows.update(windowId, { focused: true });
  await browser.tabs.update(tabId, { active: true });
  // Firefox prints the active tab of the front window, and no other.
  if (!(await expectPage(tabId, url)).active) throw new ClipError('tabChanged');

  let status: PdfStatus;
  try {
    status = await pdfTabs.saveAsPDF({ toFileName: fileName });
  } catch (error) {
    throw new ClipError('pdfFailed', error);
  }
  if (status === 'canceled') return 'cancelled';
  if (status !== 'saved' && status !== 'replaced')
    throw new ClipError('pdfFailed', new Error(`Firefox reports ${status}`));
  // Firefox prints after the user has chosen a name, which can take long.
  await expectPage(tabId, url);
  return 'saved';
}
