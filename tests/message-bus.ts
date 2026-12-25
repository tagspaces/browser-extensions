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


import { vi } from 'vitest';
import { browser } from 'wxt/browser';

type Listener = (message: unknown, sender: object, respond: (answer?: unknown) => void) => unknown;

/** One page of the extension, or its background, with the listeners it has added. */
interface Context {
  listeners: Listener[];
  /** Ends what is waiting for this context's answer. */
  gone: PromiseWithResolvers<void>;
}

const copy = (value: unknown) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/**
 * `runtime.sendMessage` as Chrome does it between the parts of an extension,
 * measured in Chromium 145: messages are copied as JSON, and what a call to a
 * closing page ends with depends on how far the page got.
 */
export function messageBus() {
  const contexts = new Set<Context>();
  let current: Context;

  /** Adds a context, whose listeners are those added while `start` runs. */
  const open = (start: () => void): (() => void) => {
    const context: Context = { listeners: [], gone: Promise.withResolvers() };
    contexts.add((current = context));
    start();
    return () => {
      contexts.delete(context);
      context.gone.resolve();
    };
  };

  vi.spyOn(browser.runtime.onMessage, 'addListener').mockImplementation((listener) => {
    current.listeners.push(listener as Listener);
  });

  const sent: unknown[] = [];
  const answers: unknown[] = [];

  const { id } = browser.runtime;
  const popup = { id, url: `chrome-extension://${id}/popup.html` };
  const send = async (message: unknown, sender: object = popup) => {
    const text = JSON.stringify(message);
    sent.push(JSON.parse(text));
    // Delivered in a task of its own.
    await new Promise((resolve) => setTimeout(resolve));
    if (!contexts.size)
      throw new Error('Could not establish connection. Receiving end does not exist.');

    const answer = Promise.withResolvers<unknown>();
    const waiting: Promise<void>[] = [];
    for (const context of contexts)
      for (const listener of context.listeners)
        if (listener(JSON.parse(text), sender, (value) => answer.resolve(copy(value))) === true)
          waiting.push(context.gone.promise);

    // Listeners that answered at once come first.
    const closed = Promise.all(waiting).then(() => {
      if (!waiting.length) return undefined;
      throw new Error(
        'A listener indicated an asynchronous response by returning true, ' +
          'but the message channel closed before a response was received',
      );
    });
    const result = await Promise.race([answer.promise, closed]);
    answers.push(result);
    return result;
  };
  vi.spyOn(browser.runtime, 'sendMessage').mockImplementation(send as never);

  return { open, send, sent, answers };
}
