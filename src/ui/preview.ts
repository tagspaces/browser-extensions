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

// The preview: what a state of the clipper saves, or why there is nothing to show.
import { NoContentError, toHtml, toMarkdown, withoutLogin } from '@tagspaces/clip-core';
import { browser } from 'wxt/browser';
import { fromBase64 } from '../shared/base64';
import { t } from '../shared/i18n';
import { REASONS } from '../shared/reasons';
import type { CapturedFile, CapturedPage } from '../shared/types';
import { previewKind, type ClipperState, type ShownContent } from './clipper-state';

/**
 * Returns the function that shows what a state saves, and why there is nothing to show.
 * `onShown` gets the content of a page once it is there.
 */
export function createPreview(box: HTMLElement, onShown: (content: ShownContent) => void) {
  const reason = box.querySelector<HTMLElement>('#previewMessage')!;
  const frame = box.querySelector<HTMLIFrameElement>('#preview')!;
  const picture = box.querySelector<HTMLElement>('#previewPicture')!;
  const address = box.querySelector<HTMLElement>('#previewAddress')!;
  let shown: Pick<ClipperState, 'page' | 'base' | 'markdown'> | undefined;
  /** Of what is shown last: that it is empty, or can't be converted or shown. */
  let problem = '';
  /** How many documents were loaded. */
  let loads = 0;

  function showMessage(state: ClipperState): void {
    const { page, notice } = state;
    const kind = previewKind(state);
    // Firefox can show a page without access to its site, but then lacks the images.
    const onlyImages = page && notice === 'noAccess';
    // Nothing to show at all is worse than that.
    const text = onlyImages
      ? problem || t('noticeImagesNoAccess')
      : notice
        ? REASONS[notice]()
        : problem;
    // Reading it again every time would be a nuisance with a screen reader.
    if (reason.textContent !== text) reason.textContent = text;
    // Not `hidden`: screen readers only read out what changes in a place they know.
    reason.parentElement!.classList.toggle('is-empty', !text);
    frame.hidden = kind !== 'page' || !page || !!problem;
    picture.hidden = kind !== 'picture' || !!problem;
    address.hidden = kind !== 'address';
    box.ariaBusy = String(kind === 'page' && !page && !notice);
  }

  function showPicture(state: ClipperState): void {
    if (picture.firstChild) return;
    const { file, source } = state;
    const image = document.createElement('img');
    image.alt = '';
    image.addEventListener('error', () => {
      problem = t('noImagePreview');
      showMessage(state);
    });
    // Nothing in an SVG runs or loads in here.
    image.src = file ? addressOf(file) : (source.targetUrl ?? '');
    picture.append(image);
  }

  return (state: ClipperState): void => {
    const { page, base, markdown } = state;
    const kind = previewKind(state);
    if (kind !== 'page') {
      if (kind === 'picture') showPicture(state);
      else address.textContent = withoutLogin(state.url);
      showMessage(state);
      return;
    }
    if (shown?.page === page && shown?.base === base && shown?.markdown === markdown) {
      showMessage(state);
      return;
    }
    const current = (shown = { page, base, markdown });
    problem = '';
    showMessage(state);
    if (!page) {
      frame.srcdoc = '';
      return;
    }
    const show = async () => {
      const content = await contentOf(page, base, markdown);
      if (shown !== current) return;
      const html = markdown ? asPage(content) : withoutLinks(content);
      // For a moment, the browser goes on showing the document before, and there is no event
      // when that ends. This one is there, and complete, once this number is behind it.
      const mark = String(++loads);
      frame.srcdoc = `${isPrivateElsewhere(state) ? offline(html) : html}<!--${mark}-->`;
      showMessage(state);
      while (frame.contentDocument?.lastChild?.nodeValue !== mark) {
        await new Promise((resolve) => setTimeout(resolve, 10));
        if (shown !== current || !frame.isConnected) return;
      }
      const { body } = frame.contentDocument;
      const parts = markdown ? { text: content } : { text: body.innerText, html: content };
      onShown({ page, base, markdown, ...parts });
    };
    show().catch((error: unknown) => {
      const isEmpty = error instanceof NoContentError;
      if (!isEmpty) console.warn('The preview failed', error);
      if (shown !== current) return;
      if (isEmpty) frame.srcdoc = '';
      problem = isEmpty ? REASONS.noContent() : REASONS.convertFailed();
      showMessage(state);
    });
  };
}

/**
 * Whether the page is from a private window, but the clipper is not in one, as in Chrome.
 * What it loads has the cookies of the normal windows then. Also true if nobody knows.
 */
function isPrivateElsewhere({ source }: ClipperState): boolean {
  return source.incognito !== false && !browser.extension.inIncognitoContext;
}

/** A document that asks the web for nothing. Its images show their alternative text. */
function offline(html: string): string {
  const policy = "default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'";
  // In front of all there is, so nothing in the page can get around it. The browser puts
  // it into the head, and ignores that the type comes twice.
  return `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${policy}">${html}`;
}

/**
 * Where to load a picture from. In general that is the picture itself: opened on its own,
 * such an address is no part of the extension, unlike one with blob:. As the text of a very
 * large one takes too much memory, that is only avoided for SVG, which can have scripts.
 */
function addressOf({ parts, mime }: CapturedFile): string {
  if (parts.length === 1 || mime.includes('svg')) return `data:${mime};base64,${parts.join('')}`;
  return URL.createObjectURL(new Blob(parts.map(fromBase64), { type: mime }));
}

/** The content as Markdown or as sanitized HTML. Fails with a `NoContentError` if there is none. */
function contentOf(
  page: CapturedPage,
  content: ClipperState['base'],
  markdown: boolean,
): Promise<string> {
  const options = {
    content,
    fetchImage: async () => null,
    embedImages: false,
    fitImages: true,
    createdWith: '',
    clippedAt: '',
    mustHaveContent: true,
  };
  return markdown ? toMarkdown(page, options) : toHtml(page, options);
}

/** Markdown as an HTML document. */
function asPage(markdown: string): string {
  const doc = document.implementation.createHTMLDocument();
  const block = doc.createElement('pre');
  block.style.cssText = 'white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px;';
  block.textContent = markdown;
  doc.body.append(block);
  return doc.documentElement.outerHTML;
}

/** Its links would open in the preview, or keep the keyboard in there. */
function withoutLinks(html: string): string {
  return html.replace('<body', '<body inert');
}
