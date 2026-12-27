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

// The screen of the clipper: one state, and one function that shows it.
import { inspectPage, largestImageUrl } from '@tagspaces/clip-core';
import { browser } from 'wxt/browser';
import { missingAccess } from '../background/access';
import { isSamePage, readClicked, readPage } from '../background/page-reader';
import { t, translatePage } from '../shared/i18n';
import { detailOf, reasonOf, withCauses } from '../shared/reasons';
import { loadSettings } from '../shared/settings';
import {
  ClipError,
  type CapturedPage,
  type ClipAction,
  type ClipErrorCode,
  type JobResult,
} from '../shared/types';
import { writeToClipboard } from './clipboard';
import {
  activeMode,
  canPress,
  canSimplify,
  copyableOf,
  offerOf,
  pageFor,
  previewKind,
  toRequest,
  withCopied,
  withMode,
  withPage,
  withPress,
  withResult,
  withTab,
  type ClipperMode,
  type ClipperState,
} from './clipper-state';
import type { Clicked } from './handed-over';
import { createPreview } from './preview';
import { holdWindow, send, toBackground } from './send';

/** The buttons that save, by their ID. */
const ACTIONS: Record<string, ClipAction> = {
  saveWholePageAsHtml: 'html',
  saveAsMhtml: 'complete',
  saveScreenshot: 'screenshot',
  saveFullScreenshot: 'fullScreenshot',
  saveAsBookmark: 'bookmark',
  downloadFile: 'download',
};

const MODES: Record<string, ClipperMode> = {
  simplifiedPreview: 'simplified',
  fullPreview: 'full',
  markdownPreview: 'markdown',
};

// A tab on its way to another page is read again.
const READ_ATTEMPTS = 3;
/** Takes an error away from the toolbar button. */
const clearBadge = () => {
  // Nobody may be there to answer it.
  toBackground({ target: 'background', type: 'clear-error' }).catch(() => {});
};

/**
 * Shows the clipper in `root`. Without a page in the state, it reads the one in the tab,
 * and again when a save found that the tab went on. A page it is given stays.
 * `onSettingsOpened` is called when its button has opened the settings, and `onDone` when
 * nothing is left to do: it was asked before saving, and that is done or cancelled.
 * `clicked` is what the popup was opened for from the menu. It shows that first, and then
 * goes along with the tab like any other popup.
 */
export function mountClipper(
  root: HTMLElement,
  state: ClipperState,
  {
    onSettingsOpened,
    onDone,
    clicked,
  }: { onSettingsOpened?: () => void; onDone?: () => void; clicked?: Clicked } = {},
): void {
  buildLayout(root);
  translatePage(root.ownerDocument);
  const find = <E extends HTMLElement>(id: string) => root.querySelector<E>(`#${id}`)!;
  const title = find<HTMLInputElement>('title');
  const tags = find<HTMLInputElement>('tags');
  const showPreview = createPreview(find('previewBox'), (shown) => update({ ...state, shown }));
  const { confirm, pinned } = state;
  for (const part of root.querySelectorAll<HTMLElement>('.if-choosing')) part.hidden = !!confirm;
  for (const part of root.querySelectorAll<HTMLElement>('.if-confirming')) part.hidden = !confirm;

  const update = (next: ClipperState) => {
    state = next;
    render();
  };

  function render(): void {
    const { activeElement: focused } = root.ownerDocument;
    setTitle(title, state.title);
    setTags(tags, state.tags);
    find('clearTags').hidden = !state.tags;

    for (const [id, mode] of Object.entries(MODES)) {
      const button = find<HTMLButtonElement>(id);
      button.disabled = !state.page || (mode === 'simplified' && !canSimplify(state));
      button.ariaPressed = String(!!state.page && activeMode(state) === mode);
    }
    find('simplifiedPreview').textContent = state.hasSelection
      ? t('modeSelection')
      : t('modeSimplified');

    const copyButton = find<HTMLButtonElement>('copyPreview');
    copyButton.disabled = !copyableOf(state);
    copyButton.ariaDisabled = String(!!state.busy);

    for (const [id, action] of Object.entries(ACTIONS)) {
      const button = find<HTMLButtonElement>(id);
      const offer = offerOf(state, action);
      button.hidden = offer === 'hidden';
      button.disabled = offer === 'no';
      // Not `disabled` while saving, which would take the focus away.
      button.ariaDisabled = String(!canPress(state, action));
      button.classList.toggle('is-saving', state.busy === action);
    }

    find('saveConfirmed').classList.toggle('is-saving', !!state.busy);
    // What is on its way to the file can't be stopped any more.
    for (const id of ['saveConfirmed', 'cancelSaving'])
      find(id).ariaDisabled = String(!!state.busy);

    find('grantAccess').hidden = state.notice !== 'noAccess';
    showStatus(find('status'), state);
    showPreview(state);
    if (focused?.matches('button') && root.contains(focused)) keepFocusNear(focused);
  }

  // ------------------------------------------------------------------------- reading

  const readsTab = !state.page && !state.file;
  let latest = 0;
  /** Settles once no word is being composed, as in Japanese, which a change would end. */
  let composed: Promise<void> | undefined;
  for (const input of [title, tags])
    input.addEventListener('compositionstart', () => {
      composed = new Promise((resolve) =>
        input.addEventListener('compositionend', () => resolve(), { once: true }),
      );
    });

  /** Shows what was found out about the page, around what the user is typing. */
  function fill(next: ClipperState): void {
    const { activeElement } = root.ownerDocument;
    // Another title would not fit to a change that has begun.
    if (activeElement === title && isWithin(title)) next = { ...next, title: state.title };
    // The next tag goes behind them.
    if (activeElement === tags && !tags.value && next.tags)
      next = { ...next, tags: `${next.tags}, ` };
    update(next);
  }

  async function read(): Promise<void> {
    const turn = ++latest;
    for (let attempt = 1; ; attempt++) {
      try {
        const { url = '', title = '' } = await browser.tabs
          .get(state.source.tabId)
          .catch((error: unknown) => {
            throw new ClipError('tabChanged', error);
          });
        await composed;
        if (turn !== latest) return;
        if (pinned && !isSamePage(url, state.url)) throw new ClipError('tabChanged');
        fill(withTab(state, { url, title }));

        const page = await readShown(url);
        const settings = await loadSettings();
        const notice = await missingForImages(page);
        await composed;
        if (turn !== latest) return;
        forgetClick();
        fill({ ...withPage(state, page, inspectPage(page), settings), notice });
        return;
      } catch (error) {
        if (turn !== latest) return;
        const notice = error instanceof ClipError ? error.code : 'convertFailed';
        if (notice === 'tabChanged' && !pinned && attempt < READ_ATTEMPTS) continue;
        console.warn('The page could not be read', error);
        update({ ...state, notice });
        return;
      }
    }
  }

  /** What was clicked, or else what the tab shows, whose address is `url`. */
  async function readShown(url: string): Promise<CapturedPage> {
    const handedOver = await clicked?.page;
    if (handedOver) return handedOver;
    if (clicked && !isSamePage(url, clicked.request.url)) forgetClick();
    return pinned || clicked
      ? readClicked(state.source, url)
      : readPage(state.source, { selection: true });
  }

  /** What is read from now on is all of the tab, and not the frame that was clicked. */
  function forgetClick(): void {
    if (!clicked) return;
    clicked = undefined;
    state = { ...state, source: { ...state.source, frameId: undefined } };
  }

  /** A page can change its address before it is read, and a press is about that address. */
  async function follow(tab: { url?: string; title?: string }): Promise<void> {
    await composed;
    // Once reading has ended, the user has seen what it found. Another page is refused then.
    if (state.page || state.notice) return;
    fill(withTab(state, { url: tab.url ?? '', title: tab.title ?? '' }));
  }

  /** For a page that was read already, but whose images are only loaded for the file. */
  async function checkAccess(): Promise<void> {
    const { page, file } = state;
    if (!page || file || previewKind(state) !== 'page') return;
    const notice = await missingForImages(page);
    // The user may have typed something meanwhile.
    update({ ...state, notice });
  }
  const logFailure = (error: unknown) => console.warn('Access could not be checked', error);

  // -------------------------------------------------------------------------- saving

  let lastPress = '';

  async function save(action: ClipAction): Promise<void> {
    if (!canPress(state, action)) return;
    const id = crypto.randomUUID();
    const replaces = state.busy && lastPress;
    lastPress = id;
    const [request, page, { file }] = [toRequest(state, action), pageFor(state, action), state];
    // Sent before anything else: the popup or window can be closed at any moment.
    const saving = send({ request, page, file, id, replaces }, pinned ? holdWindow : undefined);
    update(withPress(state, action));
    const result = await saving.catch((error: unknown): JobResult => {
      console.warn(`The background did not answer: ${withCauses(error)}`, error);
      return { ok: false, error: 'saveFailed', detail: detailOf(error) };
    });
    if (id !== lastPress) return;
    update(withResult(state, result));
    // Shown here, so it need not be at the toolbar button.
    if (state.error) clearBadge();
    if (result.ok && confirm) onDone?.();
    if (readsTab && !pinned && !result.ok && result.error === 'tabChanged') void read();
  }

  // ------------------------------------------------------------------------- copying

  async function copy(): Promise<void> {
    const content = copyableOf(state);
    if (!content || state.busy) return;
    const before = lastPress;
    // Has to be called right in the click.
    const writing = writeToClipboard(content);
    // Without a message for a moment, so that the same one is read out again.
    update(withCopied(state));
    const copied = await writing.then(
      () => true,
      (error: unknown) => {
        console.warn(`Copying failed: ${withCauses(error)}`, error);
        return false;
      },
    );
    // A save that has begun meanwhile has a message of its own, and this one is only about
    // what is still shown.
    if (lastPress === before && copyableOf(state) === content) update(withCopied(state, copied));
  }

  // ------------------------------------------------------------------------- actions

  root.addEventListener('keydown', (event) => {
    // A held key would press a button again and again, or another one that got the focus.
    const isHeld = event.key === 'Enter' && event.repeat;
    if (isHeld && (event.target as Element).closest('button')) event.preventDefault();
  });
  title.addEventListener('input', () => update({ ...state, title: title.value }));
  tags.addEventListener('input', () => update({ ...state, tags: tags.value }));
  find('clearTags').addEventListener('click', () => {
    update({ ...state, tags: '' });
    tags.focus();
  });
  for (const [id, mode] of Object.entries(MODES))
    find(id).addEventListener('click', () => update(withMode(state, mode)));
  for (const [id, action] of Object.entries(ACTIONS))
    find(id).addEventListener('click', () => void save(action));
  find('copyPreview').addEventListener('click', () => void copy());
  find('openSettings').addEventListener('click', () => {
    browser.runtime.openOptionsPage().then(onSettingsOpened, (error: unknown) => {
      console.warn('The settings could not be opened', error);
    });
  });
  find('grantAccess').addEventListener('click', () => {
    // Has to be called right in the click.
    browser.permissions.request({ origins: siteAccess() }).then(
      (granted) => {
        if (!granted) return;
        if (readsTab && !(pinned && state.page)) void read();
        else checkAccess().catch(logFailure);
      },
      (error: unknown) => {
        console.warn('Access could not be asked for', error);
        // Taken away first, so that it is read out again.
        update({ ...state, notice: undefined });
        update({ ...state, notice: 'noAccess' });
      },
    );
  });

  if (confirm) {
    const cancel = () => {
      if (!state.busy) onDone?.();
    };
    const onKey = (event: KeyboardEvent) => {
      // Both are also for the word that is being composed.
      if (event.isComposing || event.repeat) return;
      if (event.key === 'Escape') cancel();
      if (event.key !== 'Enter' || (event.target as Element).closest('a, button')) return;
      event.preventDefault();
      void save(confirm);
    };
    find('saveConfirmed').addEventListener('click', () => void save(confirm));
    find('cancelSaving').addEventListener('click', cancel);
    root.ownerDocument.addEventListener('keydown', onKey);
    // The preview keeps the keys to itself once it was clicked.
    const frame = find<HTMLIFrameElement>('preview');
    frame.addEventListener('load', () => frame.contentDocument?.addEventListener('keydown', onKey));
  }

  render();
  title.focus();
  title.scrollLeft = 0;
  clearBadge();
  if (pinned && !confirm) {
    const { tabId } = state.source;
    const onClosed = () => update({ ...state, tabClosed: true });
    browser.tabs.onRemoved.addListener((closed) => {
      if (closed === tabId) onClosed();
    });
    browser.tabs.get(tabId).catch(onClosed);
  }
  if (!readsTab) {
    checkAccess().catch(logFailure);
    return;
  }
  browser.tabs.onUpdated.addListener((tabId, change, tab) => {
    if (!pinned && tabId === state.source.tabId && change.url !== undefined) void follow(tab);
  });
  void read();
}

/** Shows a text in `root`, and nothing else. `onDone` is called for Escape. */
export function mountMessage(root: HTMLElement, text: string, onDone: () => void): void {
  root.classList.add('clipper');
  root.innerHTML = `<header>${LOGO}</header><p class="only-message" role="alert" dir="auto"></p>`;
  translatePage(root.ownerDocument);
  root.querySelector('p')!.textContent = text;
  root.ownerDocument.addEventListener('keydown', ({ key }) => {
    if (key === 'Escape') onDone();
  });
}

/**
 * Whether images of a page can't be loaded. Browsers still let the extension read the page
 * after a click on its button. Chrome also gives it the images of that site, Firefox none.
 */
async function missingForImages(page: CapturedPage): Promise<ClipErrorCode | undefined> {
  const { url, baseUrl = url, html } = page;
  const missing = (await missingAccess(url)) ?? undefined;
  if (!missing || import.meta.env.BROWSER === 'firefox') return missing;
  const images = [...new DOMParser().parseFromString(html, 'text/html').images];
  const hosts = images.map((image) => new URL(largestImageUrl(image, baseUrl) ?? url).hostname);
  // Empty for one that is in the page itself
  return hosts.some((host) => host && host !== new URL(url).hostname) ? missing : undefined;
}

/** What the extension has asked for from the start, and the user can take away. */
function siteAccess(): string[] {
  return import.meta.env.BROWSER === 'firefox' ? ['<all_urls>'] : ['http://*/*', 'https://*/*'];
}

/** Goes on to what follows if a button can't have the focus any more, or else back. */
function keepFocusNear(button: Element): void {
  const all = [...button.closest('.clipper')!.querySelectorAll<HTMLElement>('button, input')];
  const canHaveIt = (each: Element) => !each.matches(':disabled, [hidden], [hidden] *');
  if (canHaveIt(button)) return;
  const at = all.indexOf(button as HTMLElement);
  (all.slice(at).find(canHaveIt) ?? all.slice(0, at).findLast(canHaveIt))?.focus();
}

/** Whether the cursor is somewhere in the text, or a part of it is selected. */
function isWithin({ selectionStart: from, selectionEnd: to, value }: HTMLInputElement): boolean {
  if (from !== to) return from !== 0 || to !== value.length;
  return from !== 0 && from !== value.length;
}

/** What was selected completely stays so, and the cursor stays at the start or the end. */
function setTitle(input: HTMLInputElement, value: string): void {
  if (input.value === value) return;
  const { selectionStart: from, selectionEnd: to, value: before } = input;
  const isFocused = input.ownerDocument.activeElement === input;
  input.value = value;
  if (isFocused && from === 0) input.setSelectionRange(0, to === before.length ? value.length : 0);
  // The start of a long title says more than its end.
  input.scrollLeft = 0;
}

/** Changes only the part that is different, so that the cursor stays where it is. */
function setTags(input: HTMLInputElement, value: string): void {
  const { value: before } = input;
  if (before === value) return;
  const shorter = Math.min(before.length, value.length);
  let start = 0;
  while (start < shorter && before[start] === value[start]) start++;
  let same = 0;
  while (same < shorter - start && before.at(-1 - same) === value.at(-1 - same)) same++;
  input.setRangeText(
    value.slice(start, value.length - same),
    start,
    before.length - same,
    before ? 'preserve' : 'end',
  );
}

function showStatus(element: HTMLElement, state: ClipperState): void {
  const { busy, error, detail, saved, copied, pinned, page } = state;
  // Trying again would not help: the window stays with its page.
  const wentOn = pinned && page && error === 'tabChanged';
  element.classList.toggle('is-error', !busy && (!!error || copied === false));
  element.title = saved ?? '';
  if (busy) element.textContent = t('savingLabel');
  else if (error)
    element.textContent = wentOn ? t('errorTabWentOn') : reasonOf({ error, detail });
  else if (saved) {
    // Isolated, as the name can be in another direction than the rest.
    const label = document.createElement('strong');
    label.textContent = t('savedLabel');
    const name = document.createElement('bdi');
    name.textContent = saved;
    element.replaceChildren(label, ' ', name);
  } else if (copied === undefined) element.textContent = '';
  else element.textContent = copied ? t('copiedLabel') : t('errorCopyFailed');
}

const LOGO = `
  <a class="logo" href="https://www.tagspaces.org/?utm_source=webclipper" target="_blank">
    <img src="/images/web-clipper-logo.svg" alt="TagSpaces Web Clipper" />
  </a>`;

// Fixed text only. Everything that comes from a page is set as text later.
function buildLayout(root: HTMLElement): void {
  root.classList.add('clipper');
  root.innerHTML = `
    <header>
      ${LOGO}
      <button type="button" id="closePopup" class="icon-button" data-i18n-title="closeTitle">
        <i class="icon icon-close"></i>
      </button>
    </header>

    <div class="step-row">
      <h2 class="step"><span class="badge">1</span> <span id="previewLabel" data-i18n="previewLabel"></span></h2>
      <div id="contentModeSwitch" class="if-choosing" role="group" aria-labelledby="previewLabel">
        <button type="button" id="simplifiedPreview" data-i18n="modeSimplified"></button>
        <button type="button" id="fullPreview" data-i18n="modeFull"></button>
        <button type="button" id="markdownPreview" data-i18n="modeMarkdown"></button>
      </div>
      <button type="button" id="copyPreview" class="icon-button if-choosing" data-i18n-title="copyTitle">
        <i class="icon icon-copy"></i>
      </button>
      <button type="button" id="openSettings" class="icon-button if-choosing" data-i18n-title="openSettingsTitle">
        <i class="icon icon-settings"></i>
      </button>
    </div>
    <div id="previewBox">
      <div class="notice is-empty">
        <p id="previewMessage" role="status" dir="auto"></p>
        <button type="button" id="grantAccess" class="button" data-i18n="grantAccessLabel" hidden></button>
      </div>
      <iframe id="preview" sandbox="allow-same-origin" data-i18n-title="previewLabel" hidden></iframe>
      <div id="previewPicture" tabindex="0" role="group" aria-labelledby="previewLabel" hidden></div>
      <p id="previewAddress" dir="ltr" hidden></p>
      <span class="spinner"></span>
    </div>

    <label class="step" for="title"><span class="badge">2</span> <span data-i18n="editTitleLabel"></span></label>
    <input type="text" id="title" name="title" autocomplete="off" spellcheck="false" dir="auto" />

    <label class="step" for="tags"><span class="badge">3</span> <span data-i18n="addTagLabel"></span></label>
    <div class="tags-row">
      <input type="text" id="tags" name="tags" autocomplete="off" spellcheck="false" dir="auto" aria-describedby="tagsHelp" />
      <button type="button" id="clearTags" class="icon-button" data-i18n-title="clearTagsTitle" hidden>
        <i class="icon icon-close"></i>
      </button>
    </div>
    <p id="tagsHelp" data-i18n="addTagHelp"></p>

    <div class="actions if-confirming" hidden>
      <button type="button" id="saveConfirmed" class="button">
        <i class="icon icon-download"></i><i class="spinner"></i><span data-i18n="saveLabel"></span>
      </button>
      <button type="button" id="cancelSaving" class="button is-secondary">
        <i class="icon icon-close"></i><span data-i18n="cancelLabel"></span>
      </button>
    </div>
    <h2 class="step if-choosing"><span class="badge">4</span> <span id="actionsLabel" data-i18n="saveFileLabel"></span></h2>
    <div id="savingActionsArea" class="actions if-choosing" role="group" aria-labelledby="actionsLabel">
      <button type="button" id="saveWholePageAsHtml" class="button" data-i18n-title="savePageAsHtmlTitle">
        <i class="icon icon-text"></i><i class="spinner"></i><span data-i18n="savePageAsHtmlLabel"></span>
      </button>
      <button type="button" id="saveAsMhtml" class="button" data-i18n-title="saveAsMhtmlTitle">
        <i class="icon icon-richtext"></i><i class="spinner"></i><span data-i18n="saveAsMhtmlLabel"></span>
      </button>
      <button type="button" id="saveScreenshot" class="button" data-i18n-title="saveScreenshotTitle">
        <i class="icon icon-camera"></i><i class="spinner"></i><span data-i18n="saveScreenshotLabel"></span>
      </button>
      <button type="button" id="saveFullScreenshot" class="button" data-i18n-title="saveFullScreenshotTitle">
        <i class="icon icon-camera"></i><i class="spinner"></i><span data-i18n="saveFullScreenshotLabel"></span>
      </button>
      <button type="button" id="saveAsBookmark" class="button" data-i18n-title="saveBookmarkTitle">
        <i class="icon icon-bookmark"></i><i class="spinner"></i><span data-i18n="saveBookmarkLabel"></span>
      </button>
      <button type="button" id="downloadFile" class="button" data-i18n-title="downloadTitle">
        <i class="icon icon-download"></i><i class="spinner"></i><span data-i18n="downloadLabel"></span>
      </button>
    </div>
    <p id="status" role="status" dir="auto"></p>

    <p class="step footer if-choosing"><span class="badge">5</span> <span><span data-i18n="desktopTagSpacesLabel"></span>
      <a href="https://www.tagspaces.org/?utm_source=webclipper" target="_blank">tagspaces.org</a>.</span></p>
  `;
}
