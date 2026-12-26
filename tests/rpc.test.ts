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


import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import background from '../src/entrypoints/background';
import { ClipError, type CapturedPage } from '../src/shared/types';
import { closeWorkspaceIfIdle, getWorkspace } from '../src/workspace/host-offscreen';
import { connectWorkspace, requestClose, serveWorkspace } from '../src/workspace/rpc';
import { fetchFile, storeFile } from '../src/workspace/files';
import { createWorkspace, type Workspace } from '../src/workspace/workspace';
import { messageBus } from './message-bus';

type Bus = ReturnType<typeof messageBus>;

const page = (html: string): CapturedPage => ({ html, url: 'https://e.com/', title: 'T' });
const LARGE = page('"<b>猫🐈\\'.repeat(2_500_000)); // 20 million characters
const PIECE = 8_000_000;

let bus: Bus;
beforeEach(() => {
  bus = messageBus();
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The hidden page: opened on demand, and gone once it closes itself. */
function hiddenPage(fetch: typeof globalThis.fetch = vi.fn()) {
  const opened: Workspace[] = [];
  let close: (() => void) | undefined;
  const open = async () => {
    if (close) return;
    const workspace = createWorkspace({ fetch, now: () => new Date() });
    for (const name of ['putPage', 'convert', 'release'] as const) vi.spyOn(workspace, name);
    opened.push(workspace);
    const gone = bus.open(() =>
      serveWorkspace(workspace, () => {
        // Chrome goes on delivering messages for a moment.
        setTimeout(() => {
          gone();
          close = undefined;
        }, 5);
      }),
    );
    close = () => {
      gone();
      close = undefined;
    };
  };
  return { open: vi.fn(open), opened, isOpen: () => !!close, crash: () => close?.() };
}

const texts = (messages: unknown[]) =>
  messages.flatMap((message) => (message as { text?: string } | undefined)?.text ?? []);

describe('large content', () => {
  it('is sent and answered in pieces', async () => {
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    const id = await workspace.putPage(LARGE);
    const sentPieces = texts(bus.sent);
    expect(sentPieces.length).toBeGreaterThan(2);
    expect(await hidden.opened[0]!.getPage(id)).toEqual(LARGE);

    bus.answers.length = 0;
    expect(await workspace.getPage(id)).toEqual(LARGE);
    const answerPieces = texts(bus.answers);
    expect(answerPieces.length).toBeGreaterThan(2);
    for (const piece of [...sentPieces, ...answerPieces]) {
      expect(piece.length).toBeLessThanOrEqual(PIECE);
      // No piece ends in the middle of an emoji.
      expect(piece.slice(-1)).not.toMatch(/[\ud800-\udbff]/);
    }
  }, 30_000);

  it('is not kept once its last piece has been collected', async () => {
    const workspace = connectWorkspace(hiddenPage().open);
    const id = await workspace.putPage(page('x'.repeat(PIECE + 10)));
    await workspace.getPage(id);
    const last = bus.sent.at(-1);
    expect(last).toMatchObject({ type: 'collect', piece: 1 });
    expect(await bus.send(last)).toBeUndefined();
  }, 30_000);

  it('may arrive interleaved', async () => {
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    const pages = ['a', 'b'].map((letter) => page(letter.repeat(PIECE + 10)));
    const ids = await Promise.all(pages.map((each) => workspace.putPage(each)));
    const calls = (bus.sent as { call: string }[]).map((message) => message.call);
    expect(calls).toEqual([calls[0], calls[1], calls[0], calls[1]]);
    expect(calls[0]).not.toBe(calls[1]);
    expect(await Promise.all(ids.map((id) => workspace.getPage(id)))).toEqual(pages);
  }, 30_000);
});

it('takes files there and back without a text of the whole file', async () => {
  const hidden = hiddenPage();
  const workspace = connectWorkspace(hidden.open);
  const bytes = Buffer.from(Uint8Array.from({ length: 14_000_000 }, (_, index) => index % 251));
  await hidden.open();
  const type = { mime: 'image/png', extension: 'png' };
  const before = await hidden.opened[0]!.putFile({ base64: bytes.toString('base64'), ...type });
  const toText = vi.spyOn(JSON, 'stringify');

  const file = await fetchFile(workspace, before.id);
  expect(file).toMatchObject(type);
  expect(file.parts).toHaveLength(4);
  await workspace.release(before.id);
  const after = await storeFile(workspace, file);
  expect(after).toMatchObject({ extension: 'png', size: bytes.length });
  const lengths = toText.mock.results.map(({ value }) => (value as string | undefined)?.length ?? 0);
  toText.mockRestore();
  expect(Math.max(...lengths)).toBeLessThan(6_100_000);

  const { parts } = await fetchFile(hidden.opened[0]!, after.id);
  expect(Buffer.concat(parts.map((part) => Buffer.from(part, 'base64'))).equals(bytes)).toBe(true);
  // Nothing waits there but the file itself.
  await workspace.release(after.id);
  expect(await workspace.isIdle()).toBe(true);
}, 30_000);

it.each(['putFile', 'joinFiles'] as const)(
  'frees the parts of a file at once if it cannot be handed over (%s)',
  async (method) => {
    const workspace = createWorkspace({ fetch: vi.fn(), now: () => new Date() });
    const original = workspace[method] as (...args: unknown[]) => Promise<never>;
    let calls = 0;
    vi.spyOn(workspace, method).mockImplementation(async (...args: unknown[]) => {
      // The third part, or the end
      if (++calls === (method === 'putFile' ? 3 : 1)) throw new Error('No room');
      return original(...args);
    });
    // What was the matter counts, not what goes wrong after that.
    const free = workspace.release;
    const release = vi.spyOn(workspace, 'release').mockImplementationOnce(async (id) => {
      await free(id);
      throw new Error('Not there');
    });
    const file = { parts: ['QUJD', 'REVG', 'R0hJ'], mime: 'image/png', extension: 'png' };
    await expect(storeFile(workspace, file)).rejects.toThrow('No room');
    expect(release).toHaveBeenCalledTimes(method === 'putFile' ? 2 : 3);
    expect(await workspace.isIdle()).toBe(true);
  },
);

/** Sends only the first of two pieces, as a popup does that is closed too early. */
async function sendHalf(hidden: ReturnType<typeof hiddenPage>) {
  await hidden.open();
  await bus.send({ target: 'workspace', type: 'piece', call: 'half', piece: 0, pieces: 2, text: '{' });
}

describe('isIdle', () => {
  it('is false while receiving, but not for ever', async () => {
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    expect(await workspace.isIdle()).toBe(true);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await sendHalf(hidden);
    expect(await workspace.isIdle()).toBe(false);
    expect(await requestClose()).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('is false until a large answer has been collected', async () => {
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    const id = await workspace.putPage(page('x'.repeat(PIECE + 10)));
    const reading = workspace.getPage(id);
    await workspace.release(id);
    const closed = await requestClose();
    expect((await reading).html).toHaveLength(PIECE + 10);
    expect(closed).toBe(false);
    expect(await workspace.isIdle()).toBe(true);
  }, 30_000);
});

describe('errors', () => {
  it('keep their code', async () => {
    const failing = async () => new Response('', { status: 403 });
    const workspace = connectWorkspace(hiddenPage(failing).open);
    const error = await workspace.fetchImage('https://e.com/i.png', { incognito: false }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClipError);
    expect((error as ClipError).code).toBe('imageFailed');
    expect((error as ClipError).cause).toMatchObject({ message: 'Status 403' });
  });

  it('without a code stay ordinary errors, and are not tried again', async () => {
    const hidden = hiddenPage();
    const error = await connectWorkspace(hidden.open).getPage('unknown').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ClipError);
    expect((error as Error).message).toContain('unknown');
    expect(hidden.open).toHaveBeenCalledTimes(1);
  });

  it('are passed on when the workspace cannot be opened', async () => {
    const open = vi.fn(async () => Promise.reject(new Error('No memory')));
    await expect(connectWorkspace(open).isIdle()).rejects.toThrow('No memory');
  });
});

it('ignores foreign messages', async () => {
  const hidden = hiddenPage();
  await hidden.open();
  const isIdle = {
    target: 'workspace', type: 'piece', call: 'c', piece: 0, pieces: 1,
    text: '{"method":"isIdle","args":[]}',
  };
  expect(await bus.send(isIdle)).toBeDefined();
  expect(await bus.send(isIdle, { id: 'another-extension' })).toBeUndefined();
  const injected = { id: browser.runtime.id, url: 'https://e.com/' };
  expect(await bus.send(isIdle, injected)).toBeUndefined();
  expect(await bus.send({ ...isIdle, target: 'background' })).toBeUndefined();
  const unknown = { target: 'workspace', type: 'unknown' };
  for (const other of [null, 'text', {}, unknown]) expect(await bus.send(other)).toBeUndefined();
  expect(hidden.isOpen()).toBe(true);
});

describe('closing', () => {
  it('reopens a closed workspace and sends the call again from its first piece', async () => {
    const hidden = hiddenPage();
    let first = true;
    const ensureOpen = vi.fn(async () => {
      if (first) first = false;
      else await hidden.open();
    });
    const large = page('x'.repeat(PIECE + 10));
    const workspace = connectWorkspace(ensureOpen);
    const id = await workspace.putPage(large);
    expect(ensureOpen).toHaveBeenCalledTimes(2);
    expect((bus.sent as { piece: number }[]).map((message) => message.piece)).toEqual([0, 0, 1]);
    expect(await hidden.opened[0]!.getPage(id)).toEqual(large);
  }, 30_000);

  it('happens only when nothing is held', async () => {
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    const id = await workspace.putPage(page('x'));
    expect(await requestClose()).toBe(false);
    expect(await workspace.getPage(id)).toEqual(page('x'));
    await workspace.release(id);
    expect(await requestClose()).toBe(true);
  });

  it('does nothing when there is no hidden page', async () => {
    expect(await requestClose()).toBe(false);
  });

  // With and without another part of the extension listening, as that decides
  // whether Chrome ends a lost call with an error or with an empty answer.
  it.each([true, false])('loses no page put in meanwhile (other listeners: %s)', async (others) => {
    if (others) bus.open(() => {});
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    for (let round = 0; round < 30; round++) {
      const html = `round ${round}`;
      await hidden.open();
      const closing = requestClose();
      for (let wait = 0; wait < round % 4; wait++) await new Promise((resolve) => setTimeout(resolve));
      const id = await workspace.putPage(page(html));
      await closing;
      expect((await workspace.getPage(id)).html).toBe(html);
      await workspace.release(id);
    }
    expect(hidden.opened.length).toBeGreaterThan(1);
    const puts = hidden.opened.flatMap((each) => vi.mocked(each.putPage).mock.calls);
    expect(puts).toHaveLength(30);
  });

  it('sends a call again that was under way when the page crashed', async () => {
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    await hidden.open();
    vi.mocked(hidden.opened[0]!.putPage).mockReturnValue(new Promise(() => {}));
    const putting = workspace.putPage(page('x'));
    await vi.waitFor(() => expect(hidden.opened[0]!.putPage).toHaveBeenCalled());
    hidden.crash();
    expect(await workspace.getPage(await putting)).toEqual(page('x'));
    expect(hidden.opened).toHaveLength(2);
  });

  it('does not run a call twice that is repeated while it runs for long', async () => {
    const response = Promise.withResolvers<Response>();
    const fetch = vi.fn(() => response.promise);
    await hiddenPage(fetch).open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const [first, last] = ['{"method":"fetchImage",', '"args":["https://e.com/i.png",{"incognito":false}]}'].map(
      (text, piece) => ({ target: 'workspace', type: 'piece', call: 'c', piece, pieces: 2, text }),
    );
    await bus.send(first);
    const answers = [bus.send(last)];
    await vi.waitFor(() => expect(fetch).toHaveBeenCalled());
    await bus.send(first);
    await vi.advanceTimersByTimeAsync(60_000);
    await bus.send(first);
    answers.push(bus.send(last));
    await vi.advanceTimersByTimeAsync(10);
    response.resolve(new Response('', { status: 403 }));
    const [one, two] = await Promise.all(answers);
    expect(one).toEqual({ text: expect.stringContaining('imageFailed') });
    expect(two).toEqual(one);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('does not run a call twice whose answer was lost', async () => {
    const hidden = hiddenPage();
    const workspace = connectWorkspace(hidden.open);
    const send = vi.mocked(browser.runtime.sendMessage);
    const real = send.getMockImplementation()!;
    let lost = 0;
    send.mockImplementation((async (message: unknown) => {
      const answer = await (real as (message: unknown) => Promise<unknown>)(message);
      return lost++ ? answer : undefined;
    }) as never);
    const id = await workspace.putPage(page('x'));
    expect(lost).toBe(2);
    expect(hidden.opened[0]!.putPage).toHaveBeenCalledTimes(1);
    await workspace.release(id);
    expect(await workspace.isIdle()).toBe(true);
  });
});

describe('the hosts', () => {
  it('open one hidden page for calls made at once, and again after it closed', async () => {
    const hidden = hiddenPage();
    browser.runtime.getContexts = vi.fn(async () => (hidden.isOpen() ? [{}] : [])) as never;
    const createDocument = vi.fn(async () => {
      if (hidden.isOpen()) throw new Error('Only a single offscreen document may be created.');
      await hidden.open();
    });
    browser.offscreen.createDocument = createDocument as never;

    const pages = ['a', 'b', 'c'].map(page);
    const ids = await Promise.all(pages.map((each) => getWorkspace().putPage(each)));
    expect(createDocument).toHaveBeenCalledTimes(1);
    expect(createDocument).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'offscreen.html', reasons: ['DOM_PARSER', 'BLOBS'] }),
    );

    await closeWorkspaceIfIdle();
    expect(await Promise.all(ids.map((id) => getWorkspace().getPage(id)))).toEqual(pages);
    expect(createDocument).toHaveBeenCalledTimes(1);

    await Promise.all(ids.map((id) => getWorkspace().release(id)));
    await closeWorkspaceIfIdle();
    expect(await getWorkspace().isIdle()).toBe(true);
    expect(createDocument).toHaveBeenCalledTimes(2);
  });

  it('answer the popup from the background in Firefox and Safari', async () => {
    vi.spyOn(browser.downloads.onChanged, 'addListener').mockImplementation(() => {});
    vi.spyOn(browser.downloads.onErased, 'addListener').mockImplementation(() => {});
    vi.spyOn(browser.runtime.onConnect, 'addListener').mockImplementation(() => {});
    vi.spyOn(browser.contextMenus.onClicked, 'addListener').mockImplementation(() => {});
    vi.spyOn(browser.contextMenus, 'update').mockImplementation(((_id: string, _to: object, done: () => void) => done()) as never);
    vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
    vi.spyOn(browser.action, 'setBadgeText').mockImplementation((async () => {}) as never);
    vi.spyOn(browser.action, 'setTitle').mockImplementation((async () => {}) as never);
    bus.open(() => background.main());
    const popup = connectWorkspace(() =>
      browser.runtime.sendMessage({ target: 'background', type: 'open-workspace' }),
    );
    const id = await popup.putPage(page('x'));
    expect(await popup.getPage(id)).toEqual(page('x'));
    // The background stays open: a request to close is not for it.
    await popup.release(id);
    expect(await requestClose()).toBe(false);
    expect(await popup.isIdle()).toBe(true);
  });
});
