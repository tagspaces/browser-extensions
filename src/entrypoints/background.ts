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
import { runJob } from '../background/jobs';
import { isOwnMessage, type BackgroundMessage } from '../shared/messages';
import { getWriter } from '../writer/writer';

export default defineBackground(() => {
  // Both have to listen from the start.
  const workspace = getWorkspace();
  getWriter();

  browser.runtime.onInstalled.addListener(({ reason }) => {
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
        void runJob(request, undefined, page, controller.signal).then((result) => {
          running.delete(id);
          respond(result);
        });
        return true;
      }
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
