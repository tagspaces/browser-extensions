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
import { ClipError, type CapturedPage, type ClipSource } from '../shared/types';
import { classifyPageError } from './access';

/**
 * Whether two addresses are of one page. What follows # is only a place in the
 * page, unless it has a / or !, as in #/route, #inbox/One or #!route: then a script
 * tells pages apart by it. The tab's address can have parts that the page does not
 * see in its own: text to highlight (after :~:), a user name and a password.
 */
export function isSamePage(first = '', second = ''): boolean {
  const comparable = (address: string) => {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      return address;
    }
    const [place = ''] = url.hash.split(':~:');
    url.hash = /[/!]/.test(place) ? place : '';
    url.username = url.password = '';
    return url.href;
  };
  return comparable(first) === comparable(second);
}

/** The tab, if it still shows that page. */
export async function expectPage(tabId: number, url: string) {
  const tab = await browser.tabs.get(tabId).catch((error: unknown) => {
    throw new ClipError('tabChanged', error);
  });
  if (!isSamePage(tab.url, url)) throw new ClipError('tabChanged');
  return tab;
}

/**
 * Reads the page in a tab, or in the frame given by `source`. With `selection`,
 * also what is selected there, if that has text or media. Address and title are those
 * of the whole tab, also for a frame. With `atOnce`, it doesn't wait for a page that is
 * still loading.
 */
export async function readPage(
  { tabId, frameId = 0 }: ClipSource,
  options: { selection: boolean; atOnce?: boolean },
): Promise<CapturedPage> {
  const before = await browser.tabs.get(tabId);
  try {
    const [injected] = await browser.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      injectImmediately: options.atOnce ?? false,
      func: readDocument,
      args: [options.selection],
    });
    const read = injected?.result;
    if (!read) {
      // Chrome ends the script like this if the tab leaves a page that is still loading. It
      // can still give the old address then. Firefox runs the script first in this case.
      const { pendingUrl } = await browser.tabs.get(tabId);
      if (pendingUrl && !isSamePage(pendingUrl, before.url)) throw new ClipError('tabChanged');
      throw new Error('The page returned nothing');
    }
    // The browser's own viewer, which only has an empty page to offer.
    if (read.type === 'application/pdf') throw new ClipError('restrictedPage');
    // Chrome gives an empty text for one that gets too long.
    if (!read.html) throw new ClipError('tooLarge');
    // The script may wait for a loading page, which can change its address and title.
    // Or the tab went on to another page, before or after the script.
    const { url = '', title = '' } = await expectPage(tabId, frameId ? before.url! : read.url);
    return {
      html: read.html,
      baseUrl: read.baseUrl,
      selectionHtml: read.selectionHtml,
      selectionDir: read.selectionDir,
      selectionLang: read.selectionLang,
      title: (!frameId && read.title) || title || read.title,
      url,
    };
  } catch (error) {
    if (error instanceof ClipError && error.code === 'tabChanged') throw error;
    // If the tab went on or was closed, that is the reason.
    await expectPage(tabId, before.url ?? '');
    throw new ClipError(await classifyPageError(before.url ?? '', error), error);
  }
}

/**
 * The page at `url` for editing, with what is selected in it if that was clicked: then the
 * source has a frame. Only the selection is from there, and the page does without it if the
 * frame can't be read. Fails with `tabChanged` if the tab shows another page by now.
 */
export async function readClicked(source: ClipSource, url: string): Promise<CapturedPage> {
  const { frameId } = source;
  const read = async (from: ClipSource, selection: boolean) => {
    const page = await readPage(from, { selection });
    if (!isSamePage(page.url, url)) throw new ClipError('tabChanged');
    return page;
  };
  const page = await read({ ...source, frameId: undefined }, frameId === 0);
  if (frameId === undefined || page.selectionHtml) return page;
  try {
    const clicked = frameId ? await read(source, true) : page;
    const selected = clicked.selectionHtml ? clicked : await readFieldSelection(source);
    const { selectionHtml, selectionDir, selectionLang } = selected ?? {};
    return {
      ...page,
      selectionHtml,
      selectionDir,
      selectionLang,
      ...(frameId && { selectionBaseUrl: clicked.baseUrl }),
    };
  } catch (error) {
    if (error instanceof ClipError && error.code === 'tabChanged') throw error;
    // The frame may be gone.
    console.warn('What was selected could not be read', error);
    return page;
  }
}

type Selected = Pick<CapturedPage, 'selectionHtml' | 'selectionDir' | 'selectionLang'>;

/**
 * What is selected in a text field, as HTML. It is no part of the page's own selection.
 * Undefined if there is nothing.
 */
export async function readFieldSelection(source: ClipSource): Promise<Selected | undefined> {
  return (await runInFrame(source, selectedInField)) || undefined;
}

/**
 * The text of a link, by its address in `targetUrl`: the first one that has any, or else
 * the address without its protocol. Never fails.
 */
export async function findLinkText(source: ClipSource): Promise<string> {
  const { targetUrl = '' } = source;
  const text = await runInFrame(source, textOfLink, targetUrl).catch((error: unknown) => {
    console.warn('The text of the link could not be read', error);
    return undefined;
  });
  return text || readableAddress(targetUrl);
}

/** An image that only the page can load, as a `data:` URL. */
export async function readBlobImage(source: ClipSource): Promise<string> {
  const image = await runInFrame(source, loadBlob, source.targetUrl!);
  if (!image) throw new Error('The page returned nothing');
  return image;
}

/** Runs a function in the frame that was clicked, at once: it was on screen already. */
async function runInFrame<A extends unknown[], R>(
  { tabId, frameId = 0 }: ClipSource,
  func: (...args: A) => R | Promise<R>,
  ...args: A
): Promise<R | undefined> {
  const [injected] = await browser.scripting.executeScript({
    target: { tabId, frameIds: [frameId] },
    injectImmediately: true,
    func,
    args,
  });
  return injected?.result as R | undefined;
}

/** For people: without protocol, user name and password, and with letters instead of %E7. */
function readableAddress(url: string): string {
  try {
    const { host, pathname, search, hash } = new URL(url);
    const address = host + pathname + search + hash;
    try {
      return decodeURI(address);
    } catch {
      return address;
    }
  } catch {
    return url;
  }
}

// ------------------------------------------------------------------------ in the page

// The browser sends these there as text, so they can't use anything outside, and what two
// of them need is there twice.

function selectedInField() {
  let field = document.activeElement;
  while (field?.shadowRoot?.activeElement) field = field.shadowRoot.activeElement;
  const isField =
    field instanceof HTMLTextAreaElement ||
    (field instanceof HTMLInputElement && field.type !== 'password');
  if (!isField) return null;
  const input = field as HTMLInputElement;
  const { value, selectionStart, selectionEnd } = input;
  const text = value.slice(selectionStart ?? 0, selectionEnd ?? 0);
  if (!text.trim()) return null;
  /** An attribute of the nearest element with it, also outside the shadow tree of the node. */
  const nearest = (node: Node | null, name: string, selector: string): string => {
    if (!node) return '';
    const element = node instanceof Element ? node : node.parentElement;
    const { host = null } = node.getRootNode() as Partial<ShadowRoot>;
    return element?.closest(selector)?.getAttribute(name) ?? nearest(host, name, selector);
  };
  const container = document.createElement('div');
  for (const paragraph of text.split(/\n{2,}/)) {
    const element = document.createElement('p');
    for (const line of paragraph.split('\n')) {
      if (element.childNodes.length) element.append(document.createElement('br'));
      element.append(line);
    }
    container.append(element);
  }
  return {
    selectionHtml: container.innerHTML,
    // Browsers ignore any other `dir`.
    selectionDir: nearest(input, 'dir', '[dir=ltr i], [dir=rtl i], [dir=auto i]'),
    selectionLang: nearest(input, 'lang', '[lang]'),
  };
}

function textOfLink(address: string): string {
  for (const link of document.links) {
    if (link.href !== address) continue;
    // As it is on screen. Only a browser has `innerText`.
    const text = (link.innerText ?? link.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (text) return text;
  }
  return '';
}

async function loadBlob(address: string): Promise<string> {
  const image = await (await fetch(address)).blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error!);
    reader.readAsDataURL(image);
  });
}

function readDocument(withSelection: boolean) {
  // In a document that is not shown, copies of images and videos don't load them again.
  const inert = document.implementation.createHTMLDocument();
  const copyOf = (range: Range) => {
    const { commonAncestorContainer: root, startContainer, endContainer } = range;
    // All of a document or a shadow tree can't be copied into another one.
    if (!(root instanceof Element || root instanceof CharacterData)) return range.cloneContents();
    const copy = inert.importNode(root, true);
    /** The node in the copy that is at the same place. */
    const counterpart = (node: Node): Node => {
      if (node === root) return copy;
      let index = 0;
      for (let before = node.previousSibling; before; before = before.previousSibling) index++;
      return counterpart(node.parentNode!).childNodes[index]!;
    };
    const copied = inert.createRange();
    copied.setStart(counterpart(startContainer), range.startOffset);
    copied.setEnd(counterpart(endContainer), range.endOffset);
    return copied.cloneContents();
  };
  const container = inert.createElement('div');
  const selection = withSelection ? getSelection() : null;
  // Firefox can have several ranges.
  for (let i = 0; i < (selection?.rangeCount ?? 0); i++)
    container.append(copyOf(selection!.getRangeAt(i)));
  // It can also be just the break between two paragraphs, or a cursor.
  const visible = container.cloneNode(true) as HTMLElement;
  visible.querySelectorAll('script, style, noscript, template').forEach((el) => el.remove());
  const hasSelection =
    !!visible.textContent!.trim() || !!visible.querySelector('img, svg, video, audio');
  const around = hasSelection ? selection!.getRangeAt(0).commonAncestorContainer : null;
  /** An attribute of the nearest element with it, also outside the shadow tree of the node. */
  const nearest = (node: Node | null, name: string, selector: string): string => {
    if (!node) return '';
    const element = node instanceof Element ? node : node.parentElement;
    const { host = null } = node.getRootNode() as Partial<ShadowRoot>;
    return element?.closest(selector)?.getAttribute(name) ?? nearest(host, name, selector);
  };
  return {
    html: document.documentElement.outerHTML,
    url: location.href,
    baseUrl: document.baseURI,
    title: document.title,
    type: document.contentType,
    ...(hasSelection && {
      selectionHtml: container.innerHTML,
      // Browsers ignore any other `dir`.
      selectionDir: nearest(around, 'dir', '[dir=ltr i], [dir=rtl i], [dir=auto i]'),
      selectionLang: nearest(around, 'lang', '[lang]'),
    }),
  };
}
