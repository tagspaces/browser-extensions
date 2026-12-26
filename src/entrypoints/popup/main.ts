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
import type { ClipRequest } from '../../shared/types';
import { initialState, type ClipperState } from '../../ui/clipper-state';
import { mountClipper } from '../../ui/clipper-view';
import { askForClick } from '../../ui/handed-over';

// Only a popup that "Edit and save…" has opened has a token in its address.
const token = location.search.slice(1);
const clicked = token ? await askForClick(token) : undefined;
mountClipper(document.getElementById('clipper')!, await startState(clicked?.request), {
  // Firefox leaves the popup open, in front of the settings.
  onSettingsOpened: () => window.close(),
  clicked,
});

/** The state for what was clicked, or else for the tab on screen. */
async function startState(request?: ClipRequest): Promise<ClipperState> {
  const [tab] = request
    ? [await browser.tabs.get(request.source.tabId).catch(() => undefined)]
    : await browser.tabs.query({ active: true, currentWindow: true });
  return initialState({
    source: request?.source ?? {
      tabId: tab?.id ?? browser.tabs.TAB_ID_NONE,
      windowId: tab?.windowId ?? browser.windows.WINDOW_ID_NONE,
      incognito: tab?.incognito,
    },
    url: request?.url ?? tab?.url ?? '',
    tabTitle: tab?.title ?? '',
  });
}

// Browsers stop the background after 30 s without an event. A save would have to start
// it again, and is lost if the popup closes meanwhile.
setInterval(() => {
  const message: BackgroundMessage = { target: 'background', type: 'stay-awake' };
  browser.runtime.sendMessage(message).catch(() => {});
}, 20_000);

document.getElementById('closePopup')!.addEventListener('click', () => window.close());
