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

// Hands what the clipper shows over to the background, which saves it.
import { browser } from 'wxt/browser';
import type { Content } from '../background/jobs';
import type { BackgroundMessage } from '../shared/messages';
import { OwnError, type ClipRequest, type JobResult } from '../shared/types';
import { storeFile } from '../workspace/files';
import { connectWorkspace } from '../workspace/rpc';

// Up to this many characters, a page or a file goes along with the request to save it. Chrome
// limits a message to 64 MiB, and a character takes up to 3 bytes, or 6 if it is escaped.
// Firefox 162 delivers 150 million, also if the popup closes at once.
const sentAlong = () => (import.meta.env.BROWSER === 'firefox' ? 100_000_000 : 8_000_000);

export const toBackground = (message: BackgroundMessage): Promise<unknown> =>
  browser.runtime.sendMessage(message);

/** That of the background, or in Chrome that of the hidden page. */
export const workspace = connectWorkspace(async () => {
  await toBackground({ target: 'background', type: 'open-workspace' });
});

/**
 * Asks for a save. With content that is not too large, this takes only one message. Until
 * a larger one is on its way, `hold` keeps the user from losing it.
 */
export async function send(
  { page, file, ...run }: Omit<Extract<BackgroundMessage, { type: 'run' }>, 'target' | 'type'>,
  hold?: () => () => void,
): Promise<JobResult> {
  const ask = (more: Partial<typeof run> & Content) =>
    toBackground({ target: 'background', type: 'run', ...run, ...more });
  let answer: Promise<unknown>;
  if (lengthOf({ page, file }) <= sentAlong()) answer = ask({ page, file });
  else {
    const letGo = hold?.();
    try {
      const captured = await putAway({ page, file });
      answer = ask({ request: { ...run.request, captured } });
    } finally {
      letGo?.();
    }
  }
  const result = await answer;
  if (!result) throw new OwnError('No answer');
  return result as JobResult;
}

/** Puts it into the workspace, which gives it up if the background never gets to know. */
async function putAway({ page, file }: Content): Promise<ClipRequest['captured']> {
  if (file) return { id: (await storeFile(workspace, file, { expires: true })).id, kind: 'file' };
  return { id: await workspace.putPage(page!), kind: 'page' };
}

function lengthOf({ page, file }: Content): number {
  const texts = [...Object.values(page ?? {}), ...(file?.parts ?? [])] as (string | undefined)[];
  return texts.reduce((length, text) => length + (text?.length ?? 0), 0);
}

/** Has the browser ask before it closes the window, until the returned function is called. */
export function holdWindow(): () => void {
  const ask = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Chrome 116 to 118 need this.
    event.returnValue = true;
  };
  addEventListener('beforeunload', ask);
  return () => removeEventListener('beforeunload', ask);
}
