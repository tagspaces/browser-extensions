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
import { isOwnMessage } from '../shared/messages';
import { ClipError, OwnError, type ClipErrorCode } from '../shared/types';
import type { Workspace } from './workspace';

// Chrome limits a message to 64 MiB. In the worst case a character takes 3 bytes.
const PIECE_LENGTH = 8_000_000;
const ATTEMPTS = 5;
const PAUSE = 50;
// How long to wait for the rest of a call. A popup can close at any point.
const KEEP_FOR = 30_000;

/**
 * A call is a JSON text sent in pieces, one after another. The answer to the
 * last one is the result, or the number of pieces to collect it in. Messages
 * reach every part of the extension: whoever is not meant must not answer.
 */
type WorkspaceMessage = { target: 'workspace' } & (
  | { type: 'piece'; call: string; piece: number; pieces: number; text: string }
  | { type: 'collect'; call: string; piece: number }
  | { type: 'close-if-idle' }
);
type PieceAnswer = { text?: string; pieces?: number };
type Outcome = { value?: unknown; error?: { message: string; code?: ClipErrorCode } };

// A record, so that a method missing here is a type error.
const METHODS: Record<keyof Workspace, true> = {
  putPage: true,
  keep: true,
  getPage: true,
  inspect: true,
  convert: true,
  putFile: true,
  getFile: true,
  joinFiles: true,
  letExpire: true,
  claimFile: true,
  fetchImage: true,
  fetchPrivately: true,
  encodeScreenshot: true,
  beginStitch: true,
  addTile: true,
  finishStitch: true,
  release: true,
  isIdle: true,
};

function split(text: string): string[] {
  const pieces: string[] = [];
  let start = 0;
  do {
    let end = start + PIECE_LENGTH;
    // Not between the two halves of an emoji, which are no valid text alone.
    if (end < text.length && /[\ud800-\udbff]/.test(text[end - 1]!)) end--;
    pieces.push(text.slice(start, end));
    start = end;
  } while (start < text.length);
  return pieces;
}

// ---------------------------------------------------------------- the calling side

/** The workspace of another page. `ensureOpen` runs before each attempt to reach it. */
export function connectWorkspace(ensureOpen: () => Promise<void>): Workspace {
  const caller =
    (method: string) =>
    async (...args: unknown[]) => {
      const text = await exchange(split(JSON.stringify({ method, args })), ensureOpen);
      const { value, error } = JSON.parse(text) as Outcome;
      if (!error) return value;
      // A message without a code can also be one of the browser, from inside the workspace.
      // It counts as ours, as nobody can tell any more, and is only for the console.
      throw error.code
        ? new ClipError(error.code, new Error(error.message))
        : new OwnError(error.message);
    };
  const methods = Object.keys(METHODS).map((method) => [method, caller(method)]);
  return Object.fromEntries(methods) as Workspace;
}

/**
 * Asks the hidden page to close itself if it is idle, and says whether it did.
 * Only it can check and close in one step: a page put in between would be lost.
 */
export async function requestClose(): Promise<boolean> {
  const answer = (await send({ target: 'workspace', type: 'close-if-idle' }).catch(() => null)) as {
    closed: boolean;
  } | null;
  return answer?.closed ?? false;
}

/**
 * Sends a call and returns its answer. If the page closes meanwhile, Chrome
 * reports one of several errors or an empty answer, so after any of these the
 * whole call is sent again. The workspace knows it by its ID and runs it once.
 */
async function exchange(pieces: string[], ensureOpen: () => Promise<void>): Promise<string> {
  const call = crypto.randomUUID();
  let problem: unknown;
  for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, attempt * PAUSE));
    try {
      await ensureOpen();
      return await sendCall(call, pieces);
    } catch (error) {
      problem = error;
    }
  }
  throw problem;
}

async function sendCall(call: string, pieces: string[]): Promise<string> {
  let answer: PieceAnswer = {};
  for (const [piece, text] of pieces.entries())
    answer = await sendOrThrow({
      target: 'workspace',
      type: 'piece',
      call,
      piece,
      pieces: pieces.length,
      text,
    });
  if (answer.text !== undefined) return answer.text;

  const collected: string[] = [];
  for (let piece = 0; piece < answer.pieces!; piece++)
    collected.push((await sendOrThrow({ target: 'workspace', type: 'collect', call, piece })).text!);
  return collected.join('');
}

async function sendOrThrow(message: WorkspaceMessage): Promise<PieceAnswer> {
  const answer = (await send(message)) as PieceAnswer | null | undefined;
  if (!answer) throw new OwnError('The workspace did not answer');
  return answer;
}

const send = (message: WorkspaceMessage): Promise<unknown> => browser.runtime.sendMessage(message);

// --------------------------------------------------------------- the answering side

interface Call {
  received: string[];
  /** From the last piece on: the JSON text of an Outcome. */
  answer?: Promise<string[]>;
  /** The caller has all of the answer. */
  answered: boolean;
  timer?: ReturnType<typeof setTimeout>;
}

/**
 * Answers the calls of `connectWorkspace`. With `close`, it also closes the
 * page this runs in when asked to and idle.
 */
export function serveWorkspace(workspace: Workspace, close?: () => void): void {
  // A call with a short answer stays for a while: if that got lost, it comes again.
  const calls = new Map<string, Call>();
  let closing = false;

  /** `own` is the call that asks. */
  const isIdle = async (own?: string) =>
    (await workspace.isIdle()) &&
    [...calls].every(([id, call]) => call.answered || id === own);

  const forgetLater = (id: string, call: Call) => {
    clearTimeout(call.timer);
    call.timer = setTimeout(() => calls.delete(id), KEEP_FOR);
  };

  async function run(id: string, text: string): Promise<string[]> {
    try {
      const { method, args } = JSON.parse(text) as { method: keyof Workspace; args: unknown[] };
      if (!Object.hasOwn(METHODS, method)) throw new Error(`Unknown method ${method}`);
      const value =
        method === 'isIdle'
          ? await isIdle(id)
          : await (workspace[method] as (...args: unknown[]) => Promise<unknown>)(...args);
      return split(JSON.stringify({ value } satisfies Outcome));
    } catch (error) {
      const code = error instanceof ClipError ? error.code : undefined;
      // The message of a ClipError is only its code. The reason is in its cause.
      const reason = error instanceof ClipError ? (error.cause ?? error) : error;
      const message = reason instanceof Error ? reason.message : String(reason);
      return split(JSON.stringify({ error: { message, code } } satisfies Outcome));
    }
  }

  // These return whether they answer. Without an answer the caller starts again.
  type Respond = (answer: object) => void;

  function receive(
    { call: id, piece, pieces, text }: Extract<WorkspaceMessage, { type: 'piece' }>,
    respond: Respond,
  ): boolean {
    let call = calls.get(id);
    if (!call) {
      if (piece > 0) return false;
      calls.set(id, (call = { received: [], answered: false }));
    }
    if (piece < pieces - 1) {
      // A repeated call may still be running, and must not be forgotten then.
      if (!call.answer) {
        call.received[piece] = text;
        forgetLater(id, call);
      }
      respond({});
      return true;
    }
    clearTimeout(call.timer);
    call.answer ??= run(id, call.received.join('') + text);
    call.received = [];
    void answerWith(id, call, 0, (answer) =>
      respond(answer.length === 1 ? { text: answer[0] } : { pieces: answer.length }),
    );
    return true;
  }

  function collect(
    { call: id, piece }: Extract<WorkspaceMessage, { type: 'collect' }>,
    respond: Respond,
  ): boolean {
    const call = calls.get(id);
    if (!call?.answer) return false;
    void answerWith(id, call, piece, (answer) => respond({ text: answer[piece] }));
    return true;
  }

  async function answerWith(
    id: string,
    call: Call,
    piece: number,
    respond: (answer: string[]) => void,
  ): Promise<void> {
    const answer = await call.answer!;
    respond(answer);
    if (piece < answer.length - 1) return forgetLater(id, call);
    call.answered = true;
    // A large answer only reads something, so running it again would do no harm.
    if (answer.length > 1) {
      clearTimeout(call.timer);
      calls.delete(id);
    } else forgetLater(id, call);
  }

  function closeIfIdle(respond: Respond): boolean {
    if (!close) return false;
    // No other message is handled between the check and `closing`, as this only
    // waits for promises that are settled already.
    void isIdle().then((idle) => {
      respond({ closed: idle });
      if (!idle) return;
      // Chrome goes on delivering messages for a moment. Answering one now would
      // lose what it brought.
      closing = true;
      close();
    });
    return true;
  }

  browser.runtime.onMessage.addListener((received: unknown, sender, respond) => {
    const message = received as WorkspaceMessage | null;
    if (closing || message?.target !== 'workspace' || !isOwnMessage(sender)) return;
    // `true` keeps the answer open.
    if (handle(message, respond)) return true;
  });

  function handle(message: WorkspaceMessage, respond: Respond): boolean {
    switch (message.type) {
      case 'piece':
        return receive(message, respond);
      case 'collect':
        return collect(message, respond);
      case 'close-if-idle':
        return closeIfIdle(respond);
      default:
        return false;
    }
  }
}
