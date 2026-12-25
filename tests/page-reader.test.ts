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
import { findLinkText, readClicked, readFieldSelection } from '../src/background/page-reader';

const URL_B = 'https://e.com/b';
const source = (targetUrl: string, frameId?: number) => ({ tabId: 7, windowId: 3, frameId, targetUrl });

let run: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  run = vi.spyOn(browser.scripting, 'executeScript').mockImplementation((async ({
    func,
    args = [],
  }: {
    func: (...args: unknown[]) => unknown;
    args?: unknown[];
  }) => {
    // From its text, as the browser does it.
    const copy = new Function('args', `return (${func.toString()})(...args)`);
    return [{ frameId: 0, result: await copy(args) }];
  }) as never);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('findLinkText', () => {
  it('is the first text among the links with that address', async () => {
    document.body.innerHTML = `
      <a href="https://e.com/a">Other</a>
      <a href="${URL_B}"><img src="b.png" alt="Picture"></a>
      <a href="${URL_B}"> \n </a>
      <a href="${URL_B}">The <b>second</b>\n  &lt;i&gt;link&lt;/i&gt; 👩‍👩‍👧</a>
      <a href="${URL_B}">Third</a>`;
    expect(await findLinkText(source(URL_B))).toBe('The second <i>link</i> 👩‍👩‍👧');
  });

  it('is looked for in the frame that was clicked, without waiting for the page', async () => {
    document.body.innerHTML = `<a href="${URL_B}">B</a>`;
    await findLinkText(source(URL_B, 4));
    expect(run.mock.calls[0]![0]).toMatchObject({
      target: { tabId: 7, frameIds: [4] },
      injectImmediately: true,
    });
  });

  it.each([
    ['https://e.com/b?c=1#d', 'e.com/b?c=1#d'],
    ['http://user:secret@e.com:8080/', 'e.com:8080/'],
    ['https://ja.wikipedia.org/wiki/%E7%8C%AB', 'ja.wikipedia.org/wiki/猫'],
    ['https://e.com/100%', 'e.com/100%'],
    ['file:///a/b%20c.html', '/a/b c.html'],
  ])('is the address %s without its protocol if there is no text', async (url, text) => {
    document.body.innerHTML = `<a href="${url}"><img src="b.png"></a>`;
    expect(await findLinkText(source(url))).toBe(text);
  });

  it('is the address if the page cannot be read', async () => {
    run.mockRejectedValue(new Error('Cannot access contents of the page'));
    expect(await findLinkText(source(URL_B))).toBe('e.com/b');
  });
});

describe('readFieldSelection', () => {
  const select = (html: string) => {
    document.body.innerHTML = html;
    const field = document.body.firstElementChild as HTMLInputElement;
    field.focus();
    field.select();
  };

  it('is the selected text with its lines and paragraphs, as HTML', async () => {
    select('<textarea>One &lt;b&gt;\nTwo\n\nThree</textarea>');
    expect(await readFieldSelection(source(URL_B))).toBe('<p>One &lt;b&gt;<br>Two</p><p>Three</p>');
  });

  it('is nothing in an empty field, and never a password', async () => {
    select('<input value="">');
    expect(await readFieldSelection(source(URL_B))).toBeUndefined();
    select('<input type="password" value="secret">');
    expect(await readFieldSelection(source(URL_B))).toBeUndefined();
  });
});

describe('readClicked', () => {
  it('reads the page that was clicked, and never the one that came after it', async () => {
    const url = location.href;
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ url, title: 'T' })) as never);
    // A place in the page makes no other one of it.
    await expect(readClicked({ tabId: 7, windowId: 3 }, `${url}#below`)).resolves.toMatchObject({ url });
    await expect(readClicked({ tabId: 7, windowId: 3 }, URL_B)).rejects.toThrow('tabChanged');
  });
});
