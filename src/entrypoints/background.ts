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
import { clearError, restoreFeedback, showProgress, showResult } from '../background/feedback';
import { runJob } from '../background/jobs';
import { applyMenu, MENU_ITEMS, toMenuRequest } from '../background/menu';
import { isOwnMessage, type BackgroundMessage } from '../shared/messages';
import { onSettingsChanged } from '../shared/settings';
import type { CapturedPage, ClipRequest, JobResult } from '../shared/types';
import { getWriter } from '../writer/writer';

/** Runs a job, and shows on the toolbar button how it goes. */
async function run(
  request: ClipRequest,
  page?: CapturedPage,
  signal?: AbortSignal,
): Promise<JobResult> {
  void showProgress();
  const result = await runJob(request, undefined, page, signal);
  void showResult(result);
  return result;
}

// Browsers stop the background when nothing happens, and start it for an event. They only
// deliver that to listeners that are added right away.
export default defineBackground(() => {
  // Both have to listen from the start.
  const workspace = getWorkspace();
  getWriter();
  void restoreFeedback();

  // The browser keeps the menu while the background is stopped.
  browser.runtime.onStartup.addListener(() => void applyMenu());
  onSettingsChanged(() => void applyMenu());
  // Not in Safari on an iPhone
  browser.contextMenus?.onClicked.addListener((info, tab) => {
    if (!MENU_ITEMS.some(({ id }) => id === info.menuItemId)) return;
    if (tab?.id === undefined || tab.id === browser.tabs.TAB_ID_NONE) {
      // Not in a tab, as in the popup of an extension.
      void showProgress();
      void showResult({ ok: false, error: 'restrictedPage' });
      return;
    }
    void run(toMenuRequest(info, { ...tab, id: tab.id }));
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
        const { request, page, id = crypto.randomUUID(), replaces = '' } = message;
        running.get(replaces)?.abort();
        const controller = new AbortController();
        running.set(id, controller);
        void run(request, page, controller.signal).then((result) => {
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
