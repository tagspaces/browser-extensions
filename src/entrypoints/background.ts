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

import { getWorkspace } from '#workspace-host';
import { browser } from 'wxt/browser';
import { defineBackground } from 'wxt/utils/define-background';
import { openInstead, watchWindows } from '../background/clipper-window';
import { answerPopups, editClicked } from '../background/edit-popup';
import { clearError, restoreFeedback, showProgress, showResult } from '../background/feedback';
import { runJob, type Content } from '../background/jobs';
import { applyMenu, restoreMenu, toMenuRequest, type MenuClick } from '../background/menu';
import { isOwnMessage, type BackgroundMessage } from '../shared/messages';
import { MENU_ITEMS } from '../shared/menu-items';
import { loadSettings, onSettingsChanged } from '../shared/settings';
import type { ClipRequest, JobResult } from '../shared/types';
import { getWriter } from '../writer/writer';

/** Runs a job, and shows on the toolbar button how it goes. */
async function run(
  request: ClipRequest,
  content?: Content,
  signal?: AbortSignal,
): Promise<JobResult> {
  void showProgress();
  const result = await runJob(request, undefined, content, signal);
  void showResult(result);
  return result;
}

/**
 * Saves what was chosen in the menu, or opens the popup or a window for it. Nothing may be
 * awaited before `editClicked`.
 */
async function runFromMenu(info: MenuClick, tab: Parameters<typeof toMenuRequest>[1]) {
  const request = toMenuRequest(info, tab);
  void showProgress();
  void showResult(await saveOrAsk(request, info.menuItemId === 'edit'), request.source);
}

async function saveOrAsk(request: ClipRequest, edit: boolean): Promise<JobResult> {
  if (edit) return editClicked(request);
  // Firefox asks for the name of a PDF itself.
  const asksItself = request.action === 'complete' && import.meta.env.BROWSER === 'firefox';
  if (!asksItself && (await loadSettings()).contextMenuAskFirst)
    return openInstead(request, 'confirm');
  return runJob({ ...request, unseen: true });
}

// Browsers stop the background when nothing happens, and start it for an event. They only
// deliver that to listeners that are added right away.
export default defineBackground(() => {
  // Both have to listen from the start.
  const workspace = getWorkspace();
  getWriter();
  void restoreFeedback();
  watchWindows();
  answerPopups();

  // The browser keeps the menu while the background is stopped, but not always.
  void restoreMenu();
  browser.runtime.onStartup.addListener(() => void applyMenu());
  onSettingsChanged(() => void applyMenu());
  // Not in Safari on an iPhone
  browser.contextMenus?.onClicked.addListener((info, tab) => {
    if (!MENU_ITEMS.some(({ id }) => id === info.menuItemId)) return;
    if (tab?.id === undefined || tab.id === browser.tabs.TAB_ID_NONE) {
      // Not in a tab, as in the popup of an extension.
      void showProgress();
      const nowhere = { tabId: browser.tabs.TAB_ID_NONE, windowId: browser.windows.WINDOW_ID_NONE };
      void showResult({ ok: false, error: 'restrictedPage' }, nowhere);
      return;
    }
    void runFromMenu(info, { ...tab, id: tab.id });
  });

  browser.runtime.onInstalled.addListener(({ reason }) => {
    void applyMenu();
    if (reason === 'install')
      void browser.runtime.setUninstallURL('https://www.tagspaces.org/uninstallsurvey/');
  });

  /** Ends jobs that wait for their page, by the ID of their message. */
  const running = new Map<string, AbortController>();

  // Messages reach every part of the extension: whoever is not meant must not answer.
  browser.runtime.onMessage.addListener((received: unknown, sender, respond) => {
    const message = received as BackgroundMessage | null;
    if (message?.target !== 'background' || !isOwnMessage(sender)) return;
    switch (message.type) {
      case 'run': {
        const { request, page, file, id = crypto.randomUUID(), replaces = '' } = message;
        running.get(replaces)?.abort();
        const controller = new AbortController();
        running.set(id, controller);
        void run(request, { page, file }, controller.signal).then((result) => {
          running.delete(id);
          respond(result);
        });
        return true;
      }
      case 'clear-error':
        void clearError();
        return;
      case 'open-workspace':
        // Any call opens it. If that fails, the caller's own call will report it.
        void workspace.isIdle().then(
          () => respond(),
          () => respond(),
        );
        return true;
    }
  });
});
