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
import type { BackgroundMessage } from '../../shared/messages';
import { initialState } from '../../ui/clipper-state';
import { mountClipper } from '../../ui/clipper-view';

const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
mountClipper(
  document.getElementById('clipper')!,
  initialState({
    source: {
      tabId: tab?.id ?? browser.tabs.TAB_ID_NONE,
      windowId: tab?.windowId ?? browser.windows.WINDOW_ID_NONE,
      incognito: tab?.incognito,
    },
    url: tab?.url ?? '',
    tabTitle: tab?.title ?? '',
  }),
  // Firefox leaves the popup open, in front of the settings.
  { onSettingsOpened: () => window.close() },
);

// Browsers stop the background after 30 s without an event. A save would have to start
// it again, and is lost if the popup closes meanwhile.
setInterval(() => {
  const message: BackgroundMessage = { target: 'background', type: 'stay-awake' };
  browser.runtime.sendMessage(message).catch(() => {});
}, 20_000);

document.getElementById('closePopup')!.addEventListener('click', () => window.close());
