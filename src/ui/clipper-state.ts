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

// What the clipper shows and knows, as pure functions. The popup and the clipper
// window share it.
import {
  geoTagFromUrl,
  inspectPage,
  parseTags,
  type ContentChoice,
  type PageInspection,
} from '@tagspaces/clip-core';
import type { PendingClip } from '../background/clipper-window';
import type { Settings } from '../shared/settings';
import type {
  CapturedFile,
  CapturedPage,
  ClipAction,
  ClipErrorCode,
  ClipRequest,
  ClipSource,
  JobResult,
} from '../shared/types';

/** What the preview shows, ready to be copied, and what it was made of. */
export interface ShownContent {
  page: CapturedPage;
  base: ClipperState['base'];
  markdown: boolean;
  /** The Markdown, or else the text that a reader sees. */
  text: string;
  /** Not there for Markdown. */
  html?: string;
}

export interface ClipperState {
  source: ClipSource;
  url: string;
  title: string;
  /** As typed, separated by commas. */
  tags: string;
  /** Not there until it is read, or if it can't be. */
  page?: CapturedPage;
  readable: boolean;
  hasSelection: boolean;
  /** The part of the page to save, */
  base: 'simplified' | 'full' | 'selection';
  /** and whether as Markdown. */
  markdown: boolean;
  /** The save that is running. */
  busy?: ClipAction;
  /** That save has to wait for the page, which may never have loaded. */
  waits?: boolean;
  /** The name of the file saved last. */
  saved?: string;
  /** Why the last save failed, as in a `Failure`. */
  error?: ClipErrorCode;
  detail?: string;
  /** What the preview has shown last. It may be about to show something else. */
  shown?: ShownContent;
  /** Whether the last copy worked. */
  copied?: boolean;
  /** Why the page could not be read. If it could, what is missing nevertheless. */
  notice?: ClipErrorCode;
  /** In a window: it stays with the page it was opened for, whatever the tab shows. */
  pinned?: boolean;
  /** That tab is gone. */
  tabClosed?: boolean;
  /** The only thing to save, if the user wants to be asked for title and tags first. */
  confirm?: ClipAction;
  /** What that saves, if it was captured already. */
  file?: CapturedFile;
  /** What was filled in, to tell it from what the user typed. */
  filledTitle: string;
  filledTags: string[];
  /** The filled in tags that the user removed. After removing all, no more are wanted. */
  refusedTags: string[] | 'all';
}

export type ClipperMode = 'simplified' | 'full' | 'markdown';

export function initialState(input: {
  source: ClipSource;
  url: string;
  tabTitle: string;
}): ClipperState {
  const empty: ClipperState = {
    source: input.source,
    url: input.url,
    title: '',
    tags: '',
    readable: false,
    hasSelection: false,
    base: 'full',
    markdown: false,
    filledTitle: '',
    filledTags: [],
    refusedTags: [],
  };
  return withTab(empty, { url: input.url, title: input.tabTitle });
}

/** The state of a window: what it was opened for, and the content that belongs to that. */
export function openedState(
  { mode, source, request }: PendingClip,
  { page, file }: { page?: CapturedPage; file?: CapturedFile },
  settings: Pick<Settings, 'enableAutoTagging'>,
): ClipperState {
  const url = page?.url ?? request?.url ?? '';
  const empty = { ...initialState({ source, url, tabTitle: page?.title ?? '' }), pinned: true };
  const read = page ? withPage(empty, page, inspectPage(page), settings) : empty;
  if (mode === 'edit' || !request) return read;
  const { action, content = 'full', title = read.title, tags } = request;
  return {
    ...read,
    confirm: action,
    file,
    base: content === 'auto' ? read.base : content,
    markdown: action === 'markdown',
    title,
    tags: tags ? tags.filter(Boolean).join(', ') : read.tags,
  };
}

/** What the tab shows now, before its page is read. */
export function withTab(state: ClipperState, tab: { url: string; title: string }): ClipperState {
  const geoTag = geoTagFromUrl(tab.url);
  return {
    ...fillIn(state, tab.title, geoTag ? [geoTag] : []),
    url: tab.url,
    page: undefined,
    notice: undefined,
  };
}

export function withPage(
  state: ClipperState,
  page: CapturedPage,
  inspection: PageInspection,
  settings: Pick<Settings, 'enableAutoTagging'>,
): ClipperState {
  const { readable, geoTag, title } = inspection;
  const hasSelection = !!page.selectionHtml;
  const tags = settings.enableAutoTagging ? inspection.tags : [];
  const start = hasSelection ? 'selection' : readable ? 'simplified' : 'full';
  return {
    ...fillIn(state, title, geoTag ? [geoTag, ...tags] : tags),
    url: page.url,
    page,
    waits: undefined,
    notice: undefined,
    readable,
    hasSelection,
    base: choseFull(state) ? 'full' : start,
  };
}

export function withMode(state: ClipperState, mode: ClipperMode): ClipperState {
  if (mode === activeMode(state) || (mode === 'simplified' && !canSimplify(state))) return state;
  // What was copied is not what is shown from now on.
  const next = { ...state, copied: undefined, markdown: mode === 'markdown' };
  if (mode === 'markdown') return next;
  if (mode === 'full') return { ...next, base: 'full' };
  return { ...next, base: state.hasSelection ? 'selection' : 'simplified' };
}

/** Whether a save can start: one after another, but none has to wait for a waiting one. */
export function canPress({ busy, waits }: ClipperState, action: ClipAction): boolean {
  return !busy || (!!waits && busy !== action);
}

export function withPress(state: ClipperState, action: ClipAction): ClipperState {
  const waits = !state.page && NEEDS_CONTENT.includes(action);
  return { ...withCopied(state), busy: action, waits };
}

export function withResult(state: ClipperState, result: JobResult): ClipperState {
  const ended = { ...state, busy: undefined, waits: undefined };
  if (result.ok) return { ...ended, saved: result.fileName };
  if (result.error === 'cancelled') return ended;
  return { ...ended, error: result.error, detail: result.detail };
}

/** What can be copied: only what belongs to the page and the mode of now. */
export function copyableOf({ page, base, markdown, shown }: ClipperState): ShownContent | undefined {
  const isCurrent = shown?.page === page && shown?.base === base && shown?.markdown === markdown;
  return isCurrent ? shown : undefined;
}

/** After copying, or without `copied` while that is not known. The last save has no message then. */
export function withCopied(state: ClipperState, copied?: boolean): ClipperState {
  return { ...state, copied, saved: undefined, error: undefined, detail: undefined };
}

/** The button of the preview that is pressed. */
export function activeMode({ markdown, base }: ClipperState): ClipperMode {
  if (markdown) return 'markdown';
  return base === 'full' ? 'full' : 'simplified';
}

/** Whether the page has more to show than all of it: an article or a selection. */
export function canSimplify({ readable, hasSelection }: ClipperState): boolean {
  return readable || hasSelection;
}

// The others get by with the address and the title. For a complete page, the browser reads
// the content itself, once it is there.
const NEEDS_CONTENT: ClipAction[] = ['html', 'markdown', 'complete'];
const SAVES_CONTENT: ClipAction[] = ['html', 'markdown'];

export function previewKind({ confirm }: ClipperState): 'page' | 'picture' | 'address' {
  if (confirm === 'bookmark' || confirm === 'linkBookmark') return 'address';
  const isPicture = confirm === 'image' || confirm === 'screenshot' || confirm === 'fullScreenshot';
  return isPicture ? 'picture' : 'page';
}

/** What to send along with the request: the page, without its content if that is not needed. */
export function pageFor(
  { page, file, pinned }: ClipperState,
  action: ClipAction,
): CapturedPage | undefined {
  // The browser downloads what is in the tab. Without the page, the background makes sure
  // that this is still the same.
  if (pinned && action === 'download') return undefined;
  // That is what is saved then.
  if (file) return undefined;
  if (!page || SAVES_CONTENT.includes(action)) return page;
  return { ...page, html: '', selectionHtml: undefined };
}

/**
 * `html` saves what the preview shows, so also Markdown. The page itself is not in the
 * request. If it is not read yet, the background reads it and finds the title and tags.
 */
export function toRequest(state: ClipperState, action: ClipAction): ClipRequest {
  const { page, source, url, title, markdown, base } = state;
  const isContent = SAVES_CONTENT.includes(action);
  const unknown = !page && NEEDS_CONTENT.includes(action);
  const content: ContentChoice = page || choseFull(state) ? base : 'auto';
  return {
    action: action === 'html' && markdown ? 'markdown' : action,
    source,
    url,
    ...(isContent && { content }),
    ...(!(unknown && title === state.filledTitle) && { title }),
    ...(!(unknown && !editedTags(state)) && { tags: parseTags(state.tags) }),
  };
}

// The browser does not let the extension do these without reading the page.
const NEEDS_PAGE: ClipAction[] = ['html', 'markdown', 'complete', 'fullScreenshot'];
// These are made of what the tab shows at that moment.
const NEEDS_TAB: ClipAction[] = ['complete', 'screenshot', 'fullScreenshot', 'download'];
const LASTING: (ClipErrorCode | undefined)[] = ['restrictedPage', 'noAccess', 'fileAccess'];

/** Whether an action can be chosen, or is not there at all. */
export function offerOf(state: ClipperState, action: ClipAction): 'yes' | 'no' | 'hidden' {
  const isSafari = import.meta.env.BROWSER === 'safari';
  if (action === 'complete' && isSafari) return 'hidden';
  if (action === 'download' && (isSafari || !canDownload(state.url))) return 'hidden';
  if (state.tabClosed && (!state.page || NEEDS_TAB.includes(action))) return 'no';
  const unreadable = !state.page && LASTING.includes(state.notice);
  return unreadable && NEEDS_PAGE.includes(action) ? 'no' : 'yes';
}

const FILE_TYPES = /\.(png|jpe?g|svg|webp|gif|bmp|ico|pdf|og[gv]|mp[34])$/i;

/** Whether the tab shows a file that can be saved as it is. */
export function canDownload(url: string): boolean {
  try {
    return FILE_TYPES.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Only if there was a choice. */
function choseFull(state: ClipperState): boolean {
  return state.base === 'full' && canSimplify(state);
}

function editedTags({ tags, filledTags, refusedTags }: ClipperState): boolean {
  return listOf(tags).join() !== filledTags.join() || refusedTags.length > 0;
}

/** The tags in a text as typed. */
const listOf = (tags: string) =>
  tags
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);

/**
 * Replaces the title and tags that were filled in before. What the user typed stays, to
 * the letter: they may be in the middle of it.
 */
function fillIn(state: ClipperState, found: string, foundTags: string[]): ClipperState {
  const title = found.replace(/\s+/g, ' ').trim();
  const refusedTags = refusals(state, listOf(state.tags));
  const wasFilled = (part: string) => state.filledTags.includes(part.trim());

  const parts = state.tags.split(',');
  let filledTags: string[] = [];
  if (refusedTags !== 'all') {
    const own = parts.filter((part) => !wasFilled(part));
    const known = new Set([...own, ...refusedTags].map((tag) => tag.trim().toLowerCase()));
    filledTags = foundTags.filter((tag) => !known.has(tag.toLowerCase()));
  }
  const kept = parts.filter((part) => !wasFilled(part) || filledTags.includes(part.trim()));
  let tags = kept.join(',');
  // The space after the comma that went with the first one
  if (kept[0] !== parts[0]) tags = tags.trimStart();
  const added = filledTags.filter((tag) => !kept.some((part) => part.trim() === tag));
  return {
    ...state,
    title: state.title === state.filledTitle ? title : state.title,
    filledTitle: title,
    tags: [...(tags ? [tags] : []), ...added].join(', '),
    filledTags,
    refusedTags,
  };
}

function refusals(
  { filledTags, refusedTags }: ClipperState,
  shown: string[],
): ClipperState['refusedTags'] {
  if (refusedTags === 'all') return 'all';
  const removed = filledTags.filter((tag) => !shown.includes(tag));
  if (filledTags.length && removed.length === filledTags.length) return 'all';
  return [...refusedTags, ...removed];
}
