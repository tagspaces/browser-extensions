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
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import type { PendingClip } from '../src/background/clipper-window';
import type { ClickAnswer } from '../src/shared/messages';
import type { CapturedPage, ClipRequest } from '../src/shared/types';
import { askForClick } from '../src/ui/handed-over';
import { workspace } from '../src/ui/send';

const SOURCE = { tabId: 7, windowId: 3, incognito: false };
const REQUEST: ClipRequest = { action: 'html', source: SOURCE, url: 'https://e.com/' };
const PENDING: PendingClip = {
  mode: 'edit',
  source: SOURCE,
  request: { ...REQUEST, captured: { id: 'page-1', kind: 'page' } },
};
const PAGE = { title: 'Article' } as unknown as CapturedPage;

let answer: (message: ClickAnswer) => void;
/** The background ends the connection, or is stopped. */
let end: () => void;
const disconnect = vi.fn();
const connect = vi.fn(() => ({
  onMessage: { addListener: (listener: typeof answer) => (answer = listener) },
  onDisconnect: { addListener: (listener: typeof end) => (end = listener) },
  disconnect,
}));
const { connect: original } = browser.runtime;

beforeEach(() => {
  Object.assign(browser.runtime, { connect });
  vi.spyOn(workspace, 'getPage').mockResolvedValue(PAGE);
  vi.spyOn(workspace, 'release').mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  Object.assign(browser.runtime, { connect: original });
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('gets to know what was clicked, then the page', async () => {
  const asking = askForClick('token');
  expect(connect).toHaveBeenCalledExactlyOnceWith({ name: 'clicked:token' });
  answer({ type: 'clicked', request: REQUEST });
  const clicked = await asking;
  expect(clicked?.request).toEqual(REQUEST);
  expect(disconnect).not.toHaveBeenCalled();
  answer({ type: 'read', pending: PENDING });
  expect(await clicked?.page).toBe(PAGE);
  expect(workspace.release).toHaveBeenCalledExactlyOnceWith('page-1');
  expect(disconnect).toHaveBeenCalledTimes(1);
});

it('gets nothing for a token that says nothing any more', async () => {
  const asking = askForClick('token');
  end();
  expect(await asking).toBeUndefined();
});

it('does not wait for the page if the connection ends before that', async () => {
  const asking = askForClick('token');
  answer({ type: 'clicked', request: REQUEST });
  end();
  const clicked = await asking;
  // It is still shown what was clicked. The popup reads the page itself then.
  expect(clicked?.request).toEqual(REQUEST);
  expect(await clicked?.page).toBeUndefined();
  expect(workspace.getPage).not.toHaveBeenCalled();
});

it('gets no page if there is none, or if it is gone', async () => {
  for (const pending of [undefined, PENDING]) {
    vi.mocked(workspace.getPage).mockRejectedValue(new Error('gone'));
    const asking = askForClick('token');
    answer({ type: 'clicked', request: REQUEST });
    answer({ type: 'read', pending });
    expect(await (await asking)?.page).toBeUndefined();
  }
});
