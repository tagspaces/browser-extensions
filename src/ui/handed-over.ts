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
// How a window or a popup gets what the menu has opened it for.
import { browser } from 'wxt/browser';
import type { PendingClip } from '../background/clipper-window';
import { CLICK, type ClickAnswer } from '../shared/messages';
import type { CapturedFile, CapturedPage, ClipRequest } from '../shared/types';
import { fetchFile } from '../workspace/files';
import { requestClose } from '../workspace/rpc';
import { workspace } from './send';

/**
 * Fetches the content that was captured for this window or popup, and frees it. From then
 * on, this has the only copy. Fails if it is not there any more.
 */
export async function fetchContent({
  request,
  page,
}: PendingClip): Promise<{ page?: CapturedPage; file?: CapturedFile }> {
  const file = request?.captured?.kind === 'file' ? request.captured.id : undefined;
  const shown = request?.captured?.kind === 'page' ? request.captured.id : page;
  if (!file && !shown) return {};
  const content = {
    file: file ? await fetchFile(workspace, file) : undefined,
    page: shown ? await workspace.getPage(shown) : undefined,
  };
  for (const id of [file, shown])
    // It would be given up later on anyway.
    if (id) await workspace.release(id).catch(() => {});
  void requestClose();
  return content;
}

/** What was clicked in the menu to open a popup. */
export interface Clicked {
  request: ClipRequest;
  /** What the background has read of it. Never rejects, but there may be nothing. */
  page: Promise<CapturedPage | undefined>;
}

/**
 * Asks the background what the popup with this token was opened for. That is nothing if it
 * was given out already, as when the popup is loaded again. Never rejects.
 */
export function askForClick(token: string): Promise<Clicked | undefined> {
  return new Promise((resolve) => {
    let havePage: (page?: CapturedPage) => void;
    const page = new Promise<CapturedPage | undefined>((found) => (havePage = found));
    const port = browser.runtime.connect({ name: CLICK + token });
    const fetchPage = async (pending?: PendingClip) => {
      const content = pending && (await fetchContent(pending).catch(logFailure));
      havePage(content?.page);
      // If the popup is closed before this, the background frees the page.
      port.disconnect();
    };
    port.onMessage.addListener((answer: ClickAnswer) => {
      if (answer.type === 'close') window.close();
      else if (answer.type === 'clicked') resolve({ request: answer.request, page });
      else void fetchPage(answer.pending);
    });
    // By the background, which knows nothing of it or was stopped
    port.onDisconnect.addListener(() => {
      resolve(undefined);
      havePage();
    });
  });
}

function logFailure(error: unknown): undefined {
  console.warn('What was read for this popup is gone', error);
}
