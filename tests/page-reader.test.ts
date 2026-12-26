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
    expect(await readFieldSelection(source(URL_B))).toMatchObject({
      selectionHtml: '<p>One &lt;b&gt;<br>Two</p><p>Three</p>',
    });
  });

  it('has the direction and the language of the field', async () => {
    select('<textarea dir="rtl">One</textarea>');
    document.body.lang = 'he';
    const selected = await readFieldSelection(source(URL_B));
    document.body.removeAttribute('lang');
    expect(selected).toEqual({ selectionHtml: '<p>One</p>', selectionDir: 'rtl', selectionLang: 'he' });
  });

  it('has those from outside a shadow tree, and no direction that is none', async () => {
    document.body.innerHTML = '<div dir="RTL" lang="he"><p dir="sideways"><span dir=""></span></p></div>';
    const root = document.querySelector('span')!.attachShadow({ mode: 'open' });
    root.innerHTML = '<textarea>One</textarea>';
    const field = root.querySelector('textarea')!;
    field.focus();
    field.select();
    expect(await readFieldSelection(source(URL_B))).toMatchObject({ selectionDir: 'RTL', selectionLang: 'he' });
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

describe('a selection in the page', () => {
  afterEach(() => {
    getSelection()!.removeAllRanges();
    for (const name of ['dir', 'lang']) document.documentElement.removeAttribute(name);
  });

  it.each([
    ['the element around it', '<div dir="rtl" lang="ar"><p id="pick">One <b>two</b></p></div>', 'rtl', 'ar'],
    ['its own element', '<p id="pick" dir="ltr">One</p>', 'ltr', 'fa'],
    ['the page', '<p id="pick">One</p><p dir="ltr" lang="en">Two</p>', 'rtl', 'fa'],
    ['the element that has a valid one', '<div dir="ltr" lang="en"><p dir=""><b id="pick" dir="up">One</b></p></div>', 'ltr', 'en'],
    // Which says that the language is not known
    ['an element with an empty one', '<div lang="en"><p id="pick" lang="">One</p></div>', 'rtl', ''],
  ])('has the direction and the language of %s', async (_where, html, selectionDir, selectionLang) => {
    const { documentElement: root } = document;
    Object.assign(root, { dir: 'rtl', lang: 'fa' });
    document.body.innerHTML = html;
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ url: location.href, title: 'T' })) as never);
    const read = () => readPage({ tabId: 7, windowId: 3 }, { selection: true });
    getSelection()!.selectAllChildren(document.getElementById('pick')!);
    expect(await read()).toMatchObject({ selectionDir, selectionLang });
    // Only a part of the text
    const text = document.getElementById('pick')!.firstChild!;
    getSelection()!.setBaseAndExtent(text, 0, text, 2);
    expect(await read()).toMatchObject({ selectionHtml: 'On', selectionDir, selectionLang });
    getSelection()!.removeAllRanges();
    expect(await read()).toMatchObject({ selectionDir: undefined, selectionLang: undefined });
  });

  it('is as it is in the page, wherever it starts and ends', async () => {
    document.body.innerHTML =
      '<p>One <b>two</b><!-- x --> three</p><ul><li>a</li>\n<li id="i">b<img src="c.png"></li></ul><template><p>d</p></template><p>e</p>';
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ url: location.href, title: 'T' })) as never);
    const nodes: Node[] = [document.body];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) nodes.push(walker.currentNode);
    const lengthOf = (node: Node) => node.nodeValue?.length ?? node.childNodes.length;
    for (const [index, first] of nodes.entries())
      for (const last of nodes.slice(index)) {
        const range = document.createRange();
        range.setStart(first, Math.min(1, lengthOf(first)));
        range.setEnd(last, lengthOf(last));
        const expected = document.createElement('div');
        expected.append(range.cloneContents());
        getSelection()!.removeAllRanges();
        getSelection()!.addRange(range);
        const { selectionHtml } = await readPage({ tabId: 7, windowId: 3 }, { selection: true });
        const seen = expected.textContent!.trim() || expected.querySelector('img');
        expect(selectionHtml).toBe(seen ? expected.innerHTML : undefined);
      }
  });

  it('has none if nothing says so', async () => {
    document.body.innerHTML = '<p>One</p>';
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ url: location.href, title: 'T' })) as never);
    getSelection()!.selectAllChildren(document.body);
    const page = await readPage({ tabId: 7, windowId: 3 }, { selection: true });
    expect(page).toMatchObject({ selectionDir: '', selectionLang: '' });
  });
});

describe('a selection in a shadow tree', () => {
  // Firefox gives such a selection to the page.
  it.each(['rtl', ''])('has the direction and the language from around it (dir="%s" inside)', async (dir) => {
    document.body.innerHTML = '<div dir="ltr" lang="fa"></div>';
    const root = document.querySelector('div')!.attachShadow({ mode: 'open' });
    root.innerHTML = `Just text<p dir="${dir}">One</p>`;
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ url: location.href, title: 'T' })) as never);
    const read = async (node: Node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      const selection = { rangeCount: 1, getRangeAt: () => range };
      vi.spyOn(globalThis, 'getSelection').mockReturnValue(selection as never);
      return readPage({ tabId: 7, windowId: 3 }, { selection: true });
    };
    const inside = { selectionDir: dir || 'ltr', selectionLang: 'fa' };
    expect(await read(root.querySelector('p')!)).toMatchObject({ selectionHtml: 'One', ...inside });
    const around = { selectionDir: 'ltr', selectionLang: 'fa' };
    expect(await read(root.firstChild!)).toMatchObject({ selectionHtml: 'Just text', ...around });
    expect(await read(root)).toMatchObject(around);
  });
});

describe('a page that gives nothing back, as when the tab leaves it while it is loading', () => {
  const read = (tab: object) => {
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => ({ url: URL_B, title: 'T', ...tab })) as never);
    run.mockImplementation((async () => [{ frameId: 0, result: null }]) as never);
    return readPage({ tabId: 7, windowId: 3 }, { selection: false });
  };

  it('has changed if the tab is on its way to another page', async () => {
    await expect(read({ pendingUrl: 'https://e.com/next' })).rejects.toMatchObject({ code: 'tabChanged' });
  });

  it.each([{}, { pendingUrl: `${URL_B}#below` }])('could not be read otherwise (%j)', async (tab) => {
    await expect(read(tab)).rejects.toMatchObject({ code: 'convertFailed' });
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

  /** A page with a frame, whose ID is 4. `null` can't be read. */
  function openFrames(frames: Record<number, object | null>) {
    const tab = { url: URL_B, title: 'Tab' };
    vi.spyOn(browser.tabs, 'get').mockImplementation((async () => tab) as never);
    run.mockImplementation((async ({ target, args }: { target: { frameIds: number[] }; args: unknown[] }) => {
      const frame = frames[target.frameIds[0]!];
      if (!frame) throw new Error('Cannot access contents of the page');
      // Without arguments, it looks for a text field.
      if (!args.length) return [{ result: (frame as { field?: object }).field ?? null }];
      const { selectionHtml, ...rest } = frame as { selectionHtml?: string };
      return [{ result: { ...rest, ...(args[0] === true && { selectionHtml }) } }];
    }) as never);
  }
  const MAIN = { html: '<p>All</p>', url: URL_B, baseUrl: 'https://e.com/', title: 'Page', selectionHtml: 'Old' };
  const PICKED = { selectionHtml: '<p>x</p>', selectionDir: 'rtl', selectionLang: '' };
  const FRAME = { html: '<p>Part</p>', url: 'https://f.com/x', baseUrl: 'https://f.com/', title: 'Frame' };

  it.each([
    ['', { ...PICKED, selectionHtml: '<b>x</b>' }, '<b>x</b>'],
    ['a text field of ', { field: PICKED }, '<p>x</p>'],
  ])('takes only the selection from %sa frame', async (_where, more, selectionHtml) => {
    openFrames({ 0: MAIN, 4: { ...FRAME, ...more } });
    expect(await readClicked(source('', 4), URL_B)).toEqual({
      html: '<p>All</p>',
      url: URL_B,
      baseUrl: 'https://e.com/',
      title: 'Page',
      selectionHtml,
      selectionDir: 'rtl',
      selectionLang: '',
      selectionBaseUrl: 'https://f.com/',
    });
  });

  it('has the page alone if nothing is selected in the frame any more', async () => {
    openFrames({ 0: MAIN, 4: FRAME });
    expect((await readClicked(source('', 4), URL_B)).selectionHtml).toBeUndefined();
  });

  it.each([
    ['is gone', null],
    ['has a page that shows nothing', { ...FRAME, html: '' }],
  ])('has the page alone if the frame %s', async (_what, frame) => {
    openFrames({ 0: MAIN, 4: frame });
    const page = await readClicked(source('', 4), URL_B);
    expect(page).toMatchObject({ html: '<p>All</p>', title: 'Page' });
    expect(page.selectionHtml).toBeUndefined();
  });

  it('notices that the tab went on while it looked for the frame', async () => {
    openFrames({ 0: MAIN, 4: null });
    const read = run.getMockImplementation()!;
    run.mockImplementation((async (injection: { target: { frameIds: number[] } }) => {
      if (injection.target.frameIds[0])
        vi.mocked(browser.tabs.get).mockResolvedValue({ url: 'https://e.com/next' } as never);
      return read(injection);
    }) as never);
    await expect(readClicked(source('', 4), URL_B)).rejects.toThrow('tabChanged');
  });

  it('says why the page around a frame cannot be read', async () => {
    openFrames({ 0: null, 4: { ...FRAME, selectionHtml: 'x' } });
    vi.spyOn(browser.permissions, 'contains').mockImplementation((async () => false) as never);
    await expect(readClicked(source('', 4), URL_B)).rejects.toThrow('noAccess');
  });
});
