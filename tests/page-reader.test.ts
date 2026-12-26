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
import { findLinkText, readClicked, readFieldSelection, readPage } from '../src/background/page-reader';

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

it('says that a page is too large if its HTML is too long for a text, which Chrome gives as empty', async () => {
  const tab = { url: location.href, title: 'T' };
  vi.spyOn(browser.tabs, 'get').mockImplementation((async () => tab) as never);
  vi.spyOn(Element.prototype, 'outerHTML', 'get').mockReturnValue('');
  const reading = readPage({ tabId: 7, windowId: 3 }, { selection: false });
  await expect(reading).rejects.toMatchObject({ code: 'tooLarge' });
});

describe('readClicked', () => {
  it('reads the page that was clicked, and never the one that came after it', async () => {
    const url = location.href;
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ url, title: 'T' })) as never);
    // A place in the page makes no other one of it.
    await expect(readClicked({ tabId: 7, windowId: 3 }, `${url}#below`)).resolves.toMatchObject({ url });
    await expect(readClicked({ tabId: 7, windowId: 3 }, URL_B)).rejects.toThrow('tabChanged');
  });

  /** A page with a frame, whose ID is 4. `null` can't be read. */
  function openFrames(frames: Record<number, object | null>) {
    const tab = { url: URL_B, title: 'Tab' };
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => tab) as never);
    run.mockImplementation((async ({ target, args }: { target: { frameIds: number[] }; args: unknown[] }) => {
      const frame = frames[target.frameIds[0]!];
      if (!frame) throw new Error('Cannot access contents of the page');
      // Without arguments, it looks for a text field.
      if (!args.length) return [{ result: (frame as { field?: string }).field ?? '' }];
      const { selectionHtml, ...rest } = frame as { selectionHtml?: string };
      return [{ result: { ...rest, ...(args[0] === true && { selectionHtml }) } }];
    }) as never);
  }
  const MAIN = { html: '<p>All</p>', url: URL_B, baseUrl: 'https://e.com/', title: 'Page', selectionHtml: 'Old' };
  const FRAME = { html: '<p>Part</p>', url: 'https://f.com/x', baseUrl: 'https://f.com/', title: 'Frame' };

  it.each([
    ['', { selectionHtml: '<b>x</b>' }, '<b>x</b>'],
    ['a text field of ', { field: '<p>x</p>' }, '<p>x</p>'],
  ])('takes only the selection from %sa frame', async (_where, more, selectionHtml) => {
    openFrames({ 0: MAIN, 4: { ...FRAME, ...more } });
    expect(await readClicked(source('', 4), URL_B)).toEqual({
      html: '<p>All</p>',
      url: URL_B,
      baseUrl: 'https://e.com/',
      title: 'Page',
      selectionHtml,
      selectionBaseUrl: 'https://f.com/',
    });
  });

  it('has the page alone if nothing is selected in the frame any more', async () => {
    openFrames({ 0: MAIN, 4: FRAME });
    expect((await readClicked(source('', 4), URL_B)).selectionHtml).toBeUndefined();
  });

  it('says why the page around a frame cannot be read', async () => {
    openFrames({ 0: null, 4: { ...FRAME, selectionHtml: 'x' } });
    vi.spyOn(browser.permissions, 'contains').mockImplementation((async () => false) as never);
    await expect(readClicked(source('', 4), URL_B)).rejects.toThrow('noAccess');
  });
});
