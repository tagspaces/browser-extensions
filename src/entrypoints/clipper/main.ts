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

// The window that menu items open for title and tags, or with the reason why something
// could not be saved.
import { browser } from 'wxt/browser';
import { takePending, type PendingClip } from '../../background/clipper-window';
import type { BackgroundMessage } from '../../shared/messages';
import { reasonOf } from '../../shared/reasons';
import { t } from '../../shared/i18n';
import { loadSettings } from '../../shared/settings';
import { openedState } from '../../ui/clipper-state';
import { mountClipper, mountMessage } from '../../ui/clipper-view';
import { fetchFile } from '../../workspace/files';
import { connectWorkspace, requestClose } from '../../workspace/rpc';

const toBackground = (message: BackgroundMessage): Promise<unknown> =>
  browser.runtime.sendMessage(message);

/**
 * Fetches the content that was captured for this window, and frees it. From then on, the
 * window has the only copy. Fails if it is not there any more.
 */
async function fetchContent({ request, page }: PendingClip) {
  const file = request?.captured?.kind === 'file' ? request.captured.id : undefined;
  const shown = request?.captured?.kind === 'page' ? request.captured.id : page;
  if (!file && !shown) return {};
  const workspace = connectWorkspace(async () => {
    await toBackground({ target: 'background', type: 'open-workspace' });
  });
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

async function start(): Promise<void> {
  const root = document.getElementById('clipper')!;
  const close = () => window.close();
  const pending = await takePending(location.search.slice(1));
  if (pending?.error) {
    const { error, detail } = pending;
    return mountMessage(root, reasonOf({ error, detail }), close);
  }
  const content = pending && (await fetchContent(pending).catch(logFailure));
  // Loaded again, or found in the history. What the tab shows now is something else.
  if (!content) return mountMessage(root, t('nothingToSave'), close);
  mountClipper(root, openedState(pending, content, await loadSettings()), { onDone: close });
  // The window has a button of its own for that.
  document.getElementById('closePopup')!.hidden = true;
  keepAwake();
}

function logFailure(error: unknown): undefined {
  console.warn('What this window was opened for is gone', error);
}

/**
 * Browsers stop the background after 30 s without an event. If it had to start for a save,
 * that would be lost if the window is closed at once. So it starts as soon as the user
 * comes back to the window, but does not run for one that is just open.
 */
function keepAwake(): void {
  let last = 0;
  const wake = () => {
    if (Date.now() - last < 20_000) return;
    last = Date.now();
    toBackground({ target: 'background', type: 'stay-awake' }).catch(() => {});
  };
  for (const type of ['focus', 'pointermove', 'keydown']) addEventListener(type, wake);
}

void start();
