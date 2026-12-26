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
import { inspectPage, toHtml, toMarkdown } from '@tagspaces/clip-core';
import { browser } from 'wxt/browser';
import { missingAccess } from '../background/access';
import type { Content } from '../background/jobs';
import { isSamePage, readClicked, readPage } from '../background/page-reader';
import { fromBase64 } from '../shared/base64';
import { t, translatePage } from '../shared/i18n';
import type { BackgroundMessage } from '../shared/messages';
import { detailOf, REASONS, reasonOf, withCauses } from '../shared/reasons';
import { loadSettings } from '../shared/settings';
import {
  ClipError,
  OwnError,
  type CapturedFile,
  type CapturedPage,
  type ClipAction,
  type ClipErrorCode,
  type ClipRequest,
  type JobResult,
} from '../shared/types';
import { storeFile } from '../workspace/files';
import { connectWorkspace } from '../workspace/rpc';
import {
  activeMode,
  canPress,
  canSimplify,
  offerOf,
  pageFor,
  previewKind,
  toRequest,
  withMode,
  withPage,
  withPress,
  withResult,
  withTab,
  type ClipperMode,
  type ClipperState,
} from './clipper-state';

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
// Up to this many characters, a page or a file goes along with the request to save it. Chrome
// limits a message to 64 MiB, and a character takes up to 3 bytes, or 6 if it is escaped.
// Firefox 162 delivers 150 million, also if the popup closes at once.
const sentAlong = () => (import.meta.env.BROWSER === 'firefox' ? 100_000_000 : 8_000_000);

const toBackground = (message: BackgroundMessage): Promise<unknown> =>
  browser.runtime.sendMessage(message);

/** Takes an error away from the toolbar button. */
const clearBadge = () => {
  // Nobody may be there to answer it.
  toBackground({ target: 'background', type: 'clear-error' }).catch(() => {});
};

const workspace = connectWorkspace(async () => {
  await toBackground({ target: 'background', type: 'open-workspace' });
});

/**
 * Shows the clipper in `root`. Without a page in the state, it reads the one in the tab,
 * and again when a save found that the tab went on. A page it is given stays.
 * `onSettingsOpened` is called when its button has opened the settings, and `onDone` when
 * nothing is left to do: it was asked before saving, and that is done or cancelled.
 */
export function mountClipper(
  root: HTMLElement,
  state: ClipperState,
  { onSettingsOpened, onDone }: { onSettingsOpened?: () => void; onDone?: () => void } = {},
): void {
  buildLayout(root);
  translatePage(root.ownerDocument);
  const find = <E extends HTMLElement>(id: string) => root.querySelector<E>(`#${id}`)!;
  const title = find<HTMLInputElement>('title');
  const tags = find<HTMLInputElement>('tags');
  const showPreview = createPreview(find('previewBox'));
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

        const page = await (pinned
          ? readClicked(state.source, url)
          : readPage(state.source, { selection: true }));
        const settings = await loadSettings();
        const notice = await missingForImages(page);
        await composed;
        if (turn !== latest) return;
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

  // ------------------------------------------------------------------------- actions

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
 * Whether the images of a page can't be loaded. Firefox still lets the extension read the
 * page after a click on its button, but no more than that.
 */
async function missingForImages({ url }: CapturedPage): Promise<ClipErrorCode | undefined> {
  if (import.meta.env.BROWSER !== 'firefox') return undefined;
  return (await missingAccess(url)) ?? undefined;
}

/** What the extension has asked for from the start, and the user can take away. */
function siteAccess(): string[] {
  return import.meta.env.BROWSER === 'firefox' ? ['<all_urls>'] : ['http://*/*', 'https://*/*'];
}

/**
 * Asks for a save. With content that is not too large, this takes only one message. Until
 * a larger one is on its way, `hold` keeps the user from losing it.
 */
async function send(
  { page, file, ...run }: Omit<Extract<BackgroundMessage, { type: 'run' }>, 'target' | 'type'>,
  hold?: () => () => void,
): Promise<JobResult> {
  const ask = (more: Partial<typeof run> & Content) =>
    toBackground({ target: 'background', type: 'run', ...run, ...more });
  let answer: Promise<unknown>;
  if (lengthOf({ page, file }) <= sentAlong()) answer = ask({ page, file });
  else {
    const letGo = hold?.();
    try {
      const captured = await putAway({ page, file });
      answer = ask({ request: { ...run.request, captured } });
    } finally {
      letGo?.();
    }
  }
  const result = await answer;
  if (!result) throw new OwnError('No answer');
  return result as JobResult;
}

/** Puts it into the workspace, which gives it up if the background never gets to know. */
async function putAway({ page, file }: Content): Promise<ClipRequest['captured']> {
  if (file) return { id: (await storeFile(workspace, file, { expires: true })).id, kind: 'file' };
  return { id: await workspace.putPage(page!), kind: 'page' };
}

function lengthOf({ page, file }: Content): number {
  const texts = [...Object.values(page ?? {}), ...(file?.parts ?? [])] as (string | undefined)[];
  return texts.reduce((length, text) => length + (text?.length ?? 0), 0);
}

/** Has the browser ask before it closes the window, until the returned function is called. */
function holdWindow(): () => void {
  const ask = (event: BeforeUnloadEvent) => {
    event.preventDefault();
    // Chrome 116 to 118 need this.
    event.returnValue = true;
  };
  addEventListener('beforeunload', ask);
  return () => removeEventListener('beforeunload', ask);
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
  const { busy, error, detail, saved, pinned, page } = state;
  // Trying again would not help: the window stays with its page.
  const wentOn = pinned && page && error === 'tabChanged';
  element.classList.toggle('is-error', !busy && !!error);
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
  } else element.textContent = '';
}

// ------------------------------------------------------------------------- the preview

/** Returns the function that shows what a state saves, and why there is nothing to show. */
function createPreview(box: HTMLElement) {
  const reason = box.querySelector<HTMLElement>('#previewMessage')!;
  const frame = box.querySelector<HTMLIFrameElement>('#preview')!;
  const picture = box.querySelector<HTMLElement>('#previewPicture')!;
  const address = box.querySelector<HTMLElement>('#previewAddress')!;
  let shown: Pick<ClipperState, 'page' | 'base' | 'markdown'> | undefined;
  /** Of what is shown last: that it is empty, or can't be converted or shown. */
  let problem = '';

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
      else address.textContent = state.url;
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
    void previewOf(page, base, markdown).then(
      (html) => {
        if (shown !== current) return;
        frame.srcdoc = html ? (isPrivateElsewhere(state) ? offline(html) : html) : '';
        problem = html ? '' : t('noContentExtracted');
        showMessage(state);
      },
      (error: unknown) => {
        console.warn('The preview failed', error);
        if (shown !== current) return;
        problem = REASONS.convertFailed();
        showMessage(state);
      },
    );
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

/** The sanitized content as an HTML document, or null if there is none. */
async function previewOf(
  page: CapturedPage,
  content: ClipperState['base'],
  markdown: boolean,
): Promise<string | null> {
  const options = {
    content,
    fetchImage: async () => null,
    embedImages: false,
    fitImages: true,
    createdWith: '',
    clippedAt: '',
  };
  if (markdown) {
    const doc = document.implementation.createHTMLDocument();
    const text = await toMarkdown(page, options);
    if (!text.trim()) return null;
    const block = doc.createElement('pre');
    block.style.cssText = 'white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12px;';
    block.textContent = text;
    doc.body.append(block);
    return doc.documentElement.outerHTML;
  }
  const html = await toHtml(page, options);
  // Only to look at it. Nothing runs or loads in a document that is not shown.
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('style').forEach((style) => style.remove());
  if (!doc.body.textContent!.trim() && !doc.querySelector('img, svg, video, audio')) return null;
  // Its links would open in the preview, or keep the keyboard in there.
  return html.replace('<body', '<body inert');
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
