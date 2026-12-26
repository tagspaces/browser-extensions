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
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { openInstead, prepareEdit, type PendingClip } from '../src/background/clipper-window';
import { ClipError, type ClipRequest } from '../src/shared/types';

const discarded = vi.hoisted(() => [] as string[]);
vi.mock('#workspace-host', () => ({
  discardContent: async (ids: string[]) => void discarded.push(...ids),
}));
// Has tests of its own.
vi.mock('../src/background/clipper-window', async (original) => ({
  contentOf: (await original<typeof import('../src/background/clipper-window')>()).contentOf,
  openInstead: vi.fn(),
  prepareEdit: vi.fn(),
}));

const SOURCE = { tabId: 7, windowId: 3, incognito: false, frameId: 4 };
const REQUEST: ClipRequest = { action: 'html', source: SOURCE, url: 'https://e.com/' };
const PENDING: PendingClip = {
  mode: 'edit',
  source: SOURCE,
  request: { action: 'html', source: SOURCE, captured: { id: 'page-1', kind: 'page' } },
};
const CANCELLED = { ok: false, error: 'cancelled' };
const { action, windows, scripting } = fakeBrowser;

let editPopup: typeof import('../src/background/edit-popup');
let connected: (port: object) => void;
let openPopup: ReturnType<typeof vi.fn>;
/** What the toolbar button of the tab opens. */
let address: string;
/** The addresses of the popups that are open. */
let popups: string[];
/** The type and the state of the window that was clicked in. */
let type: string;
let state: string;
/** Whether the page is in full screen, as it says itself. */
let isFull: () => Promise<unknown>;
const tokenOf = (popup = address) => popup.split('?')[1] ?? '';

/** The popup asks what it was opened for. */
function ask(token = tokenOf(), url = browser.runtime.getURL('/popup.html' as never) as string) {
  const answers: unknown[] = [];
  let left = () => {};
  const port = {
    name: `clicked:${token}`,
    sender: { id: browser.runtime.id, url },
    postMessage: (answer: unknown) => void answers.push(answer),
    disconnect: vi.fn(),
    onDisconnect: { addListener: (listener: () => void) => (left = listener) },
  };
  connected(port);
  return { answers, port, leave: () => left() };
}

const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers();
  discarded.length = 0;
  address = 'popup.html';
  popups = [];
  type = 'normal';
  state = 'normal';
  isFull = async () => false;
  vi.mocked(openInstead).mockReset().mockResolvedValue(CANCELLED as never);
  vi.mocked(prepareEdit).mockReset().mockResolvedValue(PENDING);
  openPopup = vi.fn(async () => {});
  Object.assign(fakeBrowser, {
    action: {
      openPopup,
      setPopup: vi.fn(async ({ popup }: { popup: string }) => void (address = popup)),
      getPopup: async () => address,
    },
    windows: { get: async () => ({ type, state }) },
    scripting: { executeScript: vi.fn(async () => [{ result: await isFull() }]) },
  });
  vi.spyOn(browser.runtime.onConnect, 'addListener').mockImplementation(((listener: typeof connected) => {
    connected = listener;
  }) as never);
  Object.assign(browser.runtime, {
    getContexts: async () => popups.map((documentUrl) => ({ documentUrl })),
  });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  editPopup = await import('../src/background/edit-popup');
  editPopup.answerPopups();
});
afterEach(() => {
  Object.assign(fakeBrowser, { action, windows, scripting });
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** The result, once there is one. */
function edit(request = REQUEST) {
  const outcome: { result?: object } = {};
  void editPopup.editClicked(request).then((result) => (outcome.result = result));
  return outcome;
}

describe('the popup', () => {
  it('opens in the window that was clicked in, before anything is awaited', () => {
    edit();
    expect(openPopup).toHaveBeenCalledExactlyOnceWith({ windowId: 3 });
    expect(browser.action.setPopup).toHaveBeenCalledExactlyOnceWith({
      tabId: 7,
      popup: expect.stringMatching(/^popup\.html\?[0-9a-f-]{36}$/),
    });
  });

  it('gets to know what was clicked, then the page, and no window opens', async () => {
    const reading = Promise.withResolvers<PendingClip>();
    vi.mocked(prepareEdit).mockReturnValue(reading.promise);
    const outcome = edit();
    const { answers, leave } = ask();
    await wait(100);
    expect(answers).toEqual([{ type: 'clicked', request: REQUEST }]);
    reading.resolve(PENDING);
    await wait(0);
    expect(answers.slice(1)).toEqual([{ type: 'read', pending: PENDING }]);
    expect(outcome.result).toBeUndefined();
    leave();
    await wait(100);
    expect(outcome.result).toEqual(CANCELLED);
    expect(openInstead).not.toHaveBeenCalled();
    expect(prepareEdit).toHaveBeenCalledTimes(1);
    // If it was closed before it had fetched that
    expect(discarded).toEqual(['page-1']);
  });

  it('reads the page itself if that failed here', async () => {
    vi.mocked(prepareEdit).mockRejectedValue(new ClipError('tabChanged'));
    const outcome = edit();
    const { answers, leave } = ask();
    await wait(100);
    expect(answers).toEqual([{ type: 'clicked', request: REQUEST }, { type: 'read' }]);
    leave();
    await wait(100);
    // The popup says what is wrong, so the button does not.
    expect(outcome.result).toEqual(CANCELLED);
  });

  it.each([
    ['in a window that the user has put in full screen', 100, false],
    ['just before nobody waits for it any more', 4_970, false],
    ['just before that, and was seen already', 4_970, true],
  ])('is the only one that opens if it asks %s', async (_, after, isSeen) => {
    vi.stubEnv('BROWSER', 'firefox');
    state = 'fullscreen';
    if (after > 1_000) openPopup.mockReturnValue(new Promise(() => {}));
    const outcome = edit();
    if (isSeen) popups = [`moz-extension://id/popup.html?${tokenOf()}`];
    await wait(after);
    const { answers, leave } = ask();
    await wait(2_000);
    expect(answers).toEqual([
      { type: 'clicked', request: REQUEST },
      { type: 'read', pending: PENDING },
    ]);
    // It may still be fetching that.
    expect(discarded).toEqual([]);
    expect(outcome.result).toBeUndefined();
    leave();
    await wait(100);
    expect(outcome.result).toEqual(CANCELLED);
    expect(openInstead).not.toHaveBeenCalled();
  });

  it('is an ordinary one again when the user opens it after that', async () => {
    edit();
    const token = tokenOf();
    ask();
    await wait(100);
    expect(address).toBe('popup.html');
    // Loaded again
    const { answers, port } = ask(token);
    await wait(100);
    expect(answers).toEqual([]);
    expect(port.disconnect).toHaveBeenCalled();
  });

  it('says nothing to anybody else', async () => {
    edit();
    const strangers = [ask(tokenOf(), 'https://e.com/'), ask('unknown'), ask('')];
    await wait(10);
    for (const { answers } of strangers) expect(answers).toEqual([]);
    const { answers } = ask();
    await wait(0);
    expect(answers[0]).toEqual({ type: 'clicked', request: REQUEST });
  });

  it('gets what belongs to it if there are two', async () => {
    edit();
    const first = tokenOf();
    const other = { ...REQUEST, source: { ...SOURCE, tabId: 8, windowId: 4 } };
    edit(other);
    const second = tokenOf();
    const popups = [ask(second), ask(first)];
    await wait(0);
    expect(popups.map(({ answers }) => answers[0])).toEqual([
      { type: 'clicked', request: other },
      { type: 'clicked', request: REQUEST },
    ]);
  });
});

describe('a window opens in its place', () => {
  /** With what was read already, and the button is as before. */
  const expectWindow = async (outcome: { result?: object }) => {
    expect(openInstead).toHaveBeenCalledExactlyOnceWith(REQUEST, 'edit', expect.any(Promise));
    expect(await vi.mocked(openInstead).mock.calls[0]![2]).toBe(PENDING);
    expect(prepareEdit).toHaveBeenCalledTimes(1);
    expect(outcome.result).toEqual(CANCELLED);
    expect(discarded).toEqual([]);
    expect(address).toBe('popup.html');
  };

  it('if the browser can only open the popup itself, as Chrome before 127', async () => {
    Object.assign(browser.action, { openPopup: undefined });
    const outcome = edit();
    await wait(100);
    await expectWindow(outcome);
  });

  it('if the browser throws right away', async () => {
    openPopup.mockImplementation(() => {
      throw new TypeError('Unexpected property "windowId"');
    });
    const outcome = edit();
    await wait(100);
    await expectWindow(outcome);
  });

  it.each(['chrome', 'firefox', 'safari'])('if %s refuses', async (name) => {
    vi.stubEnv('BROWSER', name);
    openPopup.mockRejectedValue(new Error('Browser window has no toolbar.'));
    const outcome = edit();
    await wait(100);
    await expectWindow(outcome);
  });

  it('if the browser says that it is open, but there is none', async () => {
    // One from before
    popups = ['chrome-extension://id/popup.html'];
    const outcome = edit();
    await wait(500);
    expect(openInstead).not.toHaveBeenCalled();
    await wait(1_000);
    await expectWindow(outcome);
  });

  it('if the browser never answers', async () => {
    openPopup.mockReturnValue(new Promise(() => {}));
    const outcome = edit();
    await wait(6_000);
    await expectWindow(outcome);
  });

  it('in Firefox for a window without a toolbar, where the popup is gone at once', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    type = 'popup';
    const outcome = edit();
    const { answers, leave } = ask();
    await wait(1);
    leave();
    await wait(100);
    await expectWindow(outcome);
    expect(answers).toEqual([{ type: 'close' }]);
  });

  it('in Firefox for such a window also if the popup never asks', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    type = 'popup';
    const outcome = edit();
    await wait(200);
    await expectWindow(outcome);
  });

  describe('in Firefox for a page in full screen, where the popup is gone at once', () => {
    beforeEach(() => {
      vi.stubEnv('BROWSER', 'firefox');
      state = 'fullscreen';
      isFull = async () => true;
    });

    it('also if it was never seen', async () => {
      const outcome = edit();
      await wait(200);
      await expectWindow(outcome);
      expect(browser.scripting.executeScript).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ target: { tabId: 7 }, injectImmediately: true }),
      );
    });

    it('also if it was seen', async () => {
      openPopup.mockReturnValue(new Promise(() => {}));
      const outcome = edit();
      popups = [`moz-extension://id/popup.html?${tokenOf()}`];
      await wait(60);
      popups = [];
      await wait(200);
      await expectWindow(outcome);
    });

    it('also if it has asked', async () => {
      const outcome = edit();
      const { answers, leave } = ask();
      await wait(1);
      leave();
      await wait(200);
      await expectWindow(outcome);
      expect(answers).toEqual([{ type: 'close' }]);
    });

    it.each([
      ['refuses to say whether it is', () => Promise.reject(new Error('Missing host permission'))],
      ['never says it', () => new Promise(() => {})],
      ['says neither', async () => undefined],
    ])('also if the page %s', async (_, answer) => {
      isFull = answer;
      const outcome = edit();
      const { answers } = ask();
      await wait(1_000);
      await expectWindow(outcome);
      expect(answers).toEqual([{ type: 'close' }]);
    });
  });

  it('and a popup that comes too late closes itself', async () => {
    const outcome = edit();
    const token = tokenOf();
    await wait(1_500);
    await expectWindow(outcome);
    const { answers } = ask(token);
    await wait(10);
    expect(answers).toEqual([{ type: 'close' }]);
    // Later on, the token says nothing any more.
    await wait(10_000);
    expect(ask(token).answers).toEqual([]);
  });

  it('and tells why there is nothing to show', async () => {
    Object.assign(browser.action, { openPopup: undefined });
    vi.mocked(openInstead).mockResolvedValue({ ok: false, error: 'tabChanged' });
    const outcome = edit();
    await wait(100);
    expect(outcome.result).toEqual({ ok: false, error: 'tabChanged' });
  });
});

describe('nothing opens or is kept if the popup is closed', () => {
  const expectNothing = async (outcome: { result?: object }) => {
    expect(outcome.result).toEqual(CANCELLED);
    await wait(10_000);
    expect(openInstead).not.toHaveBeenCalled();
    expect(discarded).toEqual(['page-1']);
    expect(address).toBe('popup.html');
  };

  it('while it loads, which Chrome reports as if it had not opened', async () => {
    vi.stubEnv('BROWSER', 'chrome');
    const opening = Promise.withResolvers<void>();
    openPopup.mockReturnValue(opening.promise);
    const outcome = edit();
    await wait(200);
    opening.reject(new Error('Failed to open popup.'));
    await wait(100);
    await expectNothing(outcome);
  });

  it('before it has asked', async () => {
    const outcome = edit();
    const token = tokenOf();
    await wait(60);
    popups = [`chrome-extension://id/popup.html?${token}`];
    await wait(100);
    popups = [];
    await wait(100);
    await expectNothing(outcome);
    expect(ask(token).answers).toEqual([]);
  });

  // In full screen as with F11, but not the page
  it.each(['normal', 'fullscreen'])(
    'before Firefox can tell that it was there (%s)',
    async (kind) => {
      vi.stubEnv('BROWSER', 'firefox');
      state = kind;
      const outcome = edit();
      await wait(1_500);
      await expectNothing(outcome);
    },
  );

  it('or if it does not ask for a long time', async () => {
    const outcome = edit();
    popups = [`chrome-extension://id/popup.html?${tokenOf()}`];
    await wait(6_000);
    await expectNothing(outcome);
  });

  it('while the page is still being read', async () => {
    const reading = Promise.withResolvers<PendingClip>();
    vi.mocked(prepareEdit).mockReturnValue(reading.promise);
    const outcome = edit();
    const { leave } = ask();
    await wait(100);
    leave();
    await wait(100);
    // The button does not have to wait for that.
    expect(outcome.result).toEqual(CANCELLED);
    reading.resolve(PENDING);
    await expectNothing(outcome);
  });
});
