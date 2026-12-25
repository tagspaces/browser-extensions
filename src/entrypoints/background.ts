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
import { isOwnMessage, type BackgroundMessage } from '../shared/messages';

export default defineBackground(() => {
  const workspace = getWorkspace();

  browser.runtime.onMessage.addListener((received: unknown, sender, respond) => {
    const message = received as BackgroundMessage | null;
    if (message?.target !== 'background' || !isOwnMessage(sender)) return;
    if (message.type === 'open-workspace') {
      // Any call opens it. If that fails, the caller's own call will report it.
      void workspace.isIdle().then(
        () => respond(),
        () => respond(),
      );
      return true;
    }
  });
});
