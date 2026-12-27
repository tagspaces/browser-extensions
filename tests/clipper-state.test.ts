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

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PageInspection } from '@tagspaces/clip-core';
import type { PendingClip } from '../src/background/clipper-window';
import type { CapturedPage, ClipAction, ClipErrorCode, ClipRequest } from '../src/shared/types';
import {
  activeMode,
  canPress,
  canDownload,
  copyableOf,
  initialState,
  offerOf,
  openedState,
  pageFor,
  previewKind,
  toRequest,
  withCopied,
  withMode,
  withPage,
  withPress,
  withResult,
  withTab,
  type ClipperState,
} from '../src/ui/clipper-state';

const SOURCE = { tabId: 7, windowId: 3 };
const ON = { enableAutoTagging: true };
const OFF = { enableAutoTagging: false };
const MAP_URL = 'https://www.openstreetmap.org/#map=15/48.1401285/11.5732137';
const PLACE = '8FWH4HRF+37';

const captured = (more: Partial<CapturedPage> = {}): CapturedPage => ({
  html: '<p>Text</p>',
  url: 'https://e.com/a',
  title: 'Page title',
  ...more,
});
const found = (more: Partial<PageInspection> = {}): PageInspection => ({
  readable: true,
  title: 'Article title',
  tags: ['clipping', 'web-archive'],
  ...more,
});
const start = (url = 'https://e.com/a') =>
  initialState({ source: SOURCE, url, tabTitle: 'Tab title' });
const selected = () =>
  withPage(start(), captured({ selectionHtml: '<b>x</b>' }), found({ readable: false }), OFF);

afterEach(() => void vi.unstubAllEnvs());

describe('title', () => {
  it("is the tab's until the page is read, then the article's", () => {
    expect(start().title).toBe('Tab title');
    expect(withPage(start(), captured(), found(), OFF).title).toBe('Article title');
  });

  it('is not overwritten once the user edited it, also if it is empty now', () => {
    for (const title of ['Mine', ''])
      expect(withPage({ ...start(), title }, captured(), found(), OFF).title).toBe(title);
  });

  it('is one line', () => {
    const state = withPage(start(), captured(), found({ title: ' Two\n  lines ' }), OFF);
    expect(state.title).toBe('Two lines');
  });

  it('follows the tab to its next page, unless the user edited it', () => {
    const next = { url: 'https://e.com/b', title: 'Next' };
    const read = withPage(start(), captured(), found(), OFF);
    expect(withTab(read, next).title).toBe('Next');
    const again = withPage(withTab(read, next), captured(), found({ title: 'Next article' }), OFF);
    expect(again.title).toBe('Next article');
    const edited = withTab({ ...read, title: 'Mine' }, next);
    expect(withPage(edited, captured(), found({ title: 'Next article' }), OFF).title).toBe('Mine');
  });
});

describe('tags', () => {
  it('are taken from the page only if that is switched on', () => {
    expect(withPage(start(), captured(), found(), OFF).tags).toBe('');
    expect(withPage(start(), captured(), found(), ON).tags).toBe('clipping, web-archive');
  });

  it('have the place of a map first, even before the page is read', () => {
    const state = start(MAP_URL);
    expect(state.tags).toBe(PLACE);
    const map = captured({ url: MAP_URL });
    expect(withPage(state, map, found({ geoTag: PLACE }), OFF).tags).toBe(PLACE);
    expect(withPage(state, map, found({ geoTag: PLACE }), ON).tags).toBe(
      `${PLACE}, clipping, web-archive`,
    );
  });

  it('come after those the user has typed already, without repeating them', () => {
    const typed = (tags: string) => withPage({ ...start(), tags }, captured(), found(), ON).tags;
    expect(typed('mine, 猫')).toBe('mine, 猫, clipping, web-archive');
    expect(typed('Clipping')).toBe('Clipping, web-archive');
    expect(withPage({ ...start(), tags: 'mine ,x' }, captured(), found(), OFF).tags).toBe('mine ,x');
  });

  it.each(['foo, ', 'foo,', 'foo , b', ' foo', 'foo,, ', ' '])(
    'leave what the user is typing exactly as it is (%j)',
    (tags) => {
      const read = withPage({ ...start(), tags }, captured(), found(), ON);
      expect(read.tags).toBe(`${tags}, clipping, web-archive`);
      // Also around a place that was there from the start
      const map = { ...start(MAP_URL), tags: `${PLACE}, ${tags}` };
      const place = found({ geoTag: PLACE });
      expect(withPage(map, captured({ url: MAP_URL }), place, ON).tags).toBe(
        `${PLACE}, ${tags}, clipping, web-archive`,
      );
      expect(toRequest(read, 'html').tags).toEqual(
        [...(tags.includes('foo') ? ['foo'] : []), 'clipping', 'web-archive'],
      );
    },
  );

  const NEXT = { url: 'https://e.com/b', title: 'Next' };
  /** The user edits the tags, and the tab goes on to a page with other ones. */
  const reread = (edit: (tags: string) => string, tags = ['clipping', 'news']) => {
    const read = withPage({ ...start(), tags: 'mine' }, captured(), found(), ON);
    const moved = withTab({ ...read, tags: edit(read.tags) }, NEXT);
    return withPage(moved, captured({ url: NEXT.url }), found({ tags }), ON).tags;
  };

  it('of the page before are replaced, and those of the user stay', () => {
    expect(reread((tags) => tags)).toBe('mine, clipping, news');
    expect(reread((tags) => `${tags}, later`)).toBe('mine, later, clipping, news');
    expect(reread((tags) => `${tags}, `)).toBe('mine, , clipping, news');
    const read = withPage(start(), captured(), found(), ON);
    expect(withTab({ ...read, tags: `${read.tags}, la` }, NEXT).tags).toBe('la');
  });

  it('do not come back once the user removed them', () => {
    expect(reread(() => 'mine, web-archive')).toBe('mine, news');
    expect(reread(() => 'mine')).toBe('mine');
    expect(reread(() => '')).toBe('');
  });
});

describe('mode', () => {
  const pressed = (state: ClipperState) => [activeMode(state), state.base, state.markdown];

  it('starts with the article, or else the full page', () => {
    expect(pressed(withPage(start(), captured(), found(), OFF))).toEqual([
      'simplified',
      'simplified',
      false,
    ]);
    const plain = withPage(start(), captured(), found({ readable: false }), OFF);
    expect(pressed(plain)).toEqual(['full', 'full', false]);
    // There is nothing simplified to show.
    expect(withMode(plain, 'simplified')).toEqual(plain);
  });

  it('starts with the selection, in place of the article', () => {
    const state = selected();
    expect(pressed(state)).toEqual(['simplified', 'selection', false]);
    const full = withMode(state, 'full');
    expect(pressed(full)).toEqual(['full', 'full', false]);
    expect(pressed(withMode(full, 'simplified'))).toEqual(['simplified', 'selection', false]);
  });

  it('is converted to Markdown as it was before', () => {
    const state = selected();
    const markdown = withMode(state, 'markdown');
    expect(pressed(markdown)).toEqual(['markdown', 'selection', true]);
    const full = withMode(withMode(state, 'full'), 'markdown');
    expect(pressed(full)).toEqual(['markdown', 'full', true]);
    expect(toRequest(full, 'html')).toMatchObject({ action: 'markdown', content: 'full' });
    expect(pressed(withMode(full, 'full'))).toEqual(['full', 'full', false]);
  });

  it('stays as chosen when the page is read again', () => {
    const read = withPage(start(), captured(), found(), OFF);
    const again = (state: ClipperState, inspection = found()) =>
      withPage(withTab(state, { url: 'https://e.com/b', title: '' }), captured(), inspection, OFF);
    expect(again(withMode(read, 'full')).base).toBe('full');
    expect(again(withMode(read, 'markdown'))).toMatchObject({ base: 'simplified', markdown: true });
    // Nobody chose the full page here. There was nothing else.
    const plain = withPage(start(), captured(), found({ readable: false }), OFF);
    expect(again(plain).base).toBe('simplified');
  });
});

describe('request', () => {
  it('has the title, the tags and the part that is shown', () => {
    const read = withPage(start(), captured(), found(), OFF);
    expect(toRequest({ ...read, title: 'Mine', tags: 'a1,b , 猫' }, 'html')).toEqual({
      action: 'html',
      source: SOURCE,
      url: 'https://e.com/a',
      content: 'simplified',
      title: 'Mine',
      tags: ['a1', '猫'],
    });
    expect(toRequest(read, 'bookmark')).toEqual({
      action: 'bookmark',
      source: SOURCE,
      url: 'https://e.com/a',
      title: 'Article title',
      tags: [],
    });
    expect(toRequest(selected(), 'html').content).toBe('selection');
    expect(toRequest(withMode(read, 'markdown'), 'complete').action).toBe('complete');
  });

  it('leaves to the background what is not known before the page is read', () => {
    const known = { source: SOURCE, url: 'https://e.com/a' };
    expect(toRequest(start(), 'html')).toEqual({ ...known, action: 'html', content: 'auto' });
    expect(toRequest(start(), 'complete')).toEqual({ ...known, action: 'complete' });
    const edited = { ...start(), title: 'Mine', tags: 'a1' };
    expect(toRequest(edited, 'html')).toMatchObject({ title: 'Mine', tags: ['a1'] });
    // Cleared by the user
    expect(toRequest({ ...start(MAP_URL), tags: '' }, 'html').tags).toEqual([]);
    // These need nothing from the page, and would wait for it otherwise.
    for (const action of ['bookmark', 'screenshot', 'fullScreenshot', 'download'] as const)
      expect(toRequest(start(), action)).toMatchObject({ title: 'Tab title', tags: [] });
  });

  it('keeps the full page if that was chosen on the page before', () => {
    const full = withMode(withPage(start(), captured(), found(), OFF), 'full');
    const moved = withTab(full, { url: 'https://e.com/b', title: '' });
    expect(moved.page).toBeUndefined();
    expect(toRequest(moved, 'html').content).toBe('full');
  });
});

describe('the page sent along', () => {
  it('has its content only if that is needed', () => {
    const page = captured({ selectionHtml: '<b>x</b>', baseUrl: 'https://e.com/' });
    const read = withPage(start(), page, found(), OFF);
    expect(pageFor(read, 'html')).toEqual(page);
    for (const action of ['complete', 'bookmark', 'screenshot', 'fullScreenshot', 'download'] as const) {
      const sent = pageFor(read, action);
      expect(sent).toMatchObject({ url: page.url, title: page.title, html: '' });
      expect(sent!.selectionHtml).toBeUndefined();
      // Else the background would look for them in there.
      expect(toRequest(read, action)).toMatchObject({ title: 'Article title', tags: [] });
    }
    expect(pageFor(start(), 'bookmark')).toBeUndefined();
  });
});

describe('what is offered', () => {
  const ALL: ClipAction[] = ['html', 'complete', 'screenshot', 'fullScreenshot', 'bookmark', 'download'];
  const offers = (state: ClipperState) => ALL.map((action) => offerOf(state, action));
  const PICTURE = 'https://e.com/a.png';

  it('is everything on a normal page, and downloading only for files', () => {
    expect(offers(start())).toEqual(['yes', 'yes', 'yes', 'yes', 'yes', 'hidden']);
    expect(offers(start(PICTURE))).toEqual(['yes', 'yes', 'yes', 'yes', 'yes', 'yes']);
  });

  it.each<ClipErrorCode>(['restrictedPage', 'noAccess', 'fileAccess'])(
    'is only what does not need the page if reading gave %s',
    (notice) => {
      const state = { ...start(PICTURE), notice };
      expect(offers(state)).toEqual(['no', 'no', 'yes', 'no', 'yes', 'yes']);
    },
  );

  it('is everything after a failure that may pass', () => {
    const state: ClipperState = { ...start(), notice: 'tabChanged' };
    expect(offers(state).slice(0, 5)).toEqual(['yes', 'yes', 'yes', 'yes', 'yes']);
  });

  it('is less in Safari', () => {
    vi.stubEnv('BROWSER', 'safari');
    expect(offers(start(PICTURE))).toEqual(['yes', 'hidden', 'yes', 'yes', 'yes', 'hidden']);
  });
});

describe('a save', () => {
  it('takes away the message of the one before', () => {
    const failure = { ok: false, error: 'saveFailed', detail: 'FILE_FAILED' } as const;
    const failed = withResult(withPress(start(), 'html'), failure);
    expect(failed).toMatchObject({ busy: undefined, error: 'saveFailed', detail: 'FILE_FAILED' });
    const next = withPress(failed, 'bookmark');
    expect(next).toMatchObject({ busy: 'bookmark', error: undefined, detail: undefined });
    const saved = withResult(withPress(failed, 'html'), { ok: true, fileName: 'a.html' });
    expect(saved).toMatchObject({ busy: undefined, error: undefined, saved: 'a.html' });
    expect(withPress(saved, 'html').saved).toBeUndefined();
  });

  it('that is cancelled is no error', () => {
    const cancelled = withResult(withPress(start(), 'html'), { ok: false, error: 'cancelled' });
    expect(cancelled).toEqual(start());
  });
});

describe('copying', () => {
  const read = () => withPage(start(), captured(), found(), OFF);
  /** What the preview reports once it shows a state. */
  const contentOf = ({ page, base, markdown }: ClipperState) => ({
    page: page!,
    base,
    markdown,
    text: 'Text',
  });
  const shown = (state = read()) => ({ ...state, shown: contentOf(state) });

  it('needs what the preview shows', () => {
    expect(copyableOf(start())).toBeUndefined();
    expect(copyableOf(read())).toBeUndefined();
    expect(copyableOf(shown())).toMatchObject({ text: 'Text', base: 'simplified' });
  });

  it('never takes what was shown before', () => {
    const state = shown();
    for (const mode of ['full', 'markdown'] as const)
      expect(copyableOf(withMode(state, mode))).toBeUndefined();
    expect(copyableOf(withTab(state, { url: 'https://e.com/b', title: 'Next' }))).toBeUndefined();
    // Read again, it may be another page.
    expect(copyableOf(withPage(state, captured(), found(), OFF))).toBeUndefined();
    // Chosen again, it is still the same.
    expect(copyableOf(withMode(state, 'simplified'))).toBe(state.shown);
    expect(copyableOf(withMode(withMode(state, 'full'), 'simplified'))).toBe(state.shown);
  });

  it('and saving take away the message of each other', () => {
    const saved = withResult(withPress(start(), 'html'), { ok: true, fileName: 'a.html' });
    const failure = { ok: false, error: 'saveFailed', detail: 'Full' } as const;
    const failed = withResult(withPress(start(), 'html'), failure);
    const none = { saved: undefined, error: undefined, detail: undefined };
    for (const state of [saved, failed])
      expect(withCopied(state, true)).toMatchObject({ ...none, copied: true });
    for (const copied of [true, false])
      expect(withPress(withCopied(start(), copied), 'html').copied).toBeUndefined();
  });

  it('has no message any more once another part is shown, unlike a save', () => {
    for (const copied of [true, false]) {
      const state = withCopied(read(), copied);
      for (const mode of ['full', 'markdown'] as const) {
        expect(withMode(state, mode).copied).toBeUndefined();
        expect(withMode(withCopied(withMode(state, mode), copied), 'simplified').copied).toBeUndefined();
      }
      expect(withMode(state, 'simplified').copied).toBe(copied);
      // That can't be chosen, so the full page stays.
      const full = withCopied(withPage(start(), captured(), found({ readable: false }), OFF), copied);
      expect(withMode(full, 'simplified').copied).toBe(copied);
    }
    const saved = withResult(withPress(read(), 'html'), { ok: true, fileName: 'a.html' });
    expect(withMode(saved, 'full').saved).toBe('a.html');
    const failed = withResult(withPress(read(), 'html'), { ok: false, error: 'saveFailed' });
    expect(withMode(failed, 'full').error).toBe('saveFailed');
  });
});

describe('a press while another save runs', () => {
  it('counts only if that one still waits for the page, and is another', () => {
    const waiting = withPress(start(), 'html');
    expect(canPress(start(), 'html')).toBe(true);
    expect(canPress(waiting, 'bookmark')).toBe(true);
    // A double click
    expect(canPress(waiting, 'html')).toBe(false);
    expect(canPress(withPress(waiting, 'bookmark'), 'screenshot')).toBe(false);
    expect(canPress(withPress(waiting, 'complete'), 'screenshot')).toBe(true);
    // From here on it does not take long.
    expect(canPress(withPage(waiting, captured(), found(), OFF), 'bookmark')).toBe(false);
    const read = withPage(start(), captured(), found(), OFF);
    expect(canPress(withPress(read, 'html'), 'bookmark')).toBe(false);
    expect(canPress(withResult(waiting, { ok: true, fileName: 'a' }), 'html')).toBe(true);
  });
});

describe('a window', () => {
  const html =
    '<head><meta name="keywords" content="web"></head><article>' +
    '<p>One long sentence, with commas, so that this is an article. </p>'.repeat(20) +
    '</article>';
  const PAGE = captured({ html });
  const FILE = { parts: ['QUI='], mime: 'image/png', extension: 'png' };
  const pending = (mode: PendingClip['mode'], request: Partial<ClipRequest> = {}): PendingClip => {
    const { source = SOURCE } = request;
    return { mode, source, request: { action: 'html', source, ...request } };
  };
  const ask = (
    request: Partial<ClipRequest>,
    content: Parameters<typeof openedState>[1] = { page: PAGE },
    settings = ON,
  ) => openedState(pending('confirm', request), content, settings);

  it('for editing has the page as the popup would, but keeps to it', () => {
    const state = openedState(pending('edit'), { page: PAGE }, ON);
    expect(state).toMatchObject({ page: PAGE, pinned: true, title: 'Page title', tags: 'web' });
    expect(activeMode(state)).toBe('simplified');
    expect(state.confirm).toBeUndefined();
    const some = openedState(pending('edit'), { page: { ...PAGE, selectionHtml: '<b>x</b>' } }, OFF);
    expect(toRequest(some, 'html')).toMatchObject({ content: 'selection', tags: [] });
  });

  it('knows only the address if the page could not be read yet', () => {
    const source = { ...SOURCE, frameId: 0, incognito: true };
    const state = openedState(pending('edit', { url: PAGE.url, source }), {}, ON);
    expect(state).toMatchObject({ url: PAGE.url, title: '', pinned: true });
    expect(toRequest(state, 'html')).toEqual({
      action: 'html',
      content: 'auto',
      source,
      url: PAGE.url,
    });
  });

  it('lets the background check the tab if that is what it downloads', () => {
    const page = { ...PAGE, url: 'https://e.com/a.png' };
    const state = openedState(pending('edit'), { page }, ON);
    expect(pageFor(state, 'download')).toBeUndefined();
    expect(toRequest(state, 'download')).toMatchObject({ url: page.url, title: 'Page title' });
    // The others check it themselves.
    expect(pageFor(state, 'screenshot')).toMatchObject({ url: page.url, html: '' });
  });

  it('offers only what is still possible once the tab is closed', () => {
    const page = { ...PAGE, url: 'https://e.com/a.png' };
    const all = ['html', 'bookmark', 'complete', 'screenshot', 'fullScreenshot', 'download'] as const;
    const offers = (state: ClipperState) =>
      all.filter((action) => offerOf({ ...state, tabClosed: true }, action) === 'yes');
    expect(offers(openedState(pending('edit'), { page }, ON))).toEqual(['html', 'bookmark']);
    expect(offers(openedState(pending('edit', { url: page.url }), {}, ON))).toEqual([]);
  });

  it.each([
    ['html', 'simplified'],
    ['markdown', 'simplified'],
    ['html', 'selection'],
  ] as const)('asking first for %s shows and saves the part that was chosen (%s)', (action, content) => {
    // Also if it does not look like an article. The conversion decides about that.
    for (const page of [PAGE, captured({ selectionHtml: '<b>x</b>' })]) {
      const state = ask({ action, content }, { page });
      expect(previewKind(state)).toBe('page');
      expect(state).toMatchObject({ base: content, markdown: action === 'markdown' });
      expect(toRequest(state, state.confirm!)).toMatchObject({ action, content });
      expect(pageFor(state, state.confirm!)).toEqual(page);
    }
  });

  it('for a bookmark shows its address', () => {
    const state = ask({ action: 'bookmark' });
    expect(previewKind(state)).toBe('address');
    expect(state).toMatchObject({ title: 'Page title', tags: 'web', url: PAGE.url });
    const link = { url: MAP_URL, title: 'The link', html: '' };
    expect(ask({ action: 'linkBookmark' }, { page: link })).toMatchObject({
      title: 'The link',
      tags: PLACE,
      url: MAP_URL,
    });
  });

  it('for a file has the title and the tags it was to get', () => {
    const tags = ['web', 'screenshot', '', '20260102'];
    const state = ask({ action: 'screenshot', title: 'Shot', tags }, { file: FILE });
    expect(previewKind(state)).toBe('picture');
    expect(state).toMatchObject({ title: 'Shot', tags: 'web, screenshot, 20260102', file: FILE });
    expect(toRequest({ ...state, title: 'Mine' }, 'screenshot')).toMatchObject({
      title: 'Mine',
      tags: ['web', 'screenshot', '20260102'],
    });
    expect(previewKind(ask({ action: 'image', title: 'A', tags: [] }, { file: FILE }))).toBe('picture');
  });

  it('for a complete page shows the page, as it can not show the file', () => {
    const state = ask({ action: 'complete', title: 'All', tags: [] }, { file: FILE, page: PAGE });
    expect(previewKind(state)).toBe('page');
    expect(state).toMatchObject({ base: 'full', title: 'All', tags: '' });
    // Else the background would save that instead.
    expect(pageFor(state, 'complete')).toBeUndefined();
  });

  it('keeps the address of an image on disk, which is what is saved', () => {
    const source = { ...SOURCE, targetUrl: 'file:///a/b.png' };
    const page = { url: 'file:///a/p.html', title: 'P', html: '' };
    const state = ask({ action: 'image', source, title: 'b', tags: [] }, { page });
    expect(toRequest(state, 'image')).toMatchObject({ source, title: 'b' });
    expect(pageFor(state, 'image')).toMatchObject({ url: page.url });
  });
});

describe('canDownload', () => {
  const types = 'png jpg jpeg svg webp gif bmp ico pdf ogg ogv mp4 mp3'.split(' ');

  it.each(types)('accepts %s, whatever the case and the query', (type) => {
    expect(canDownload(`https://e.com/a.${type}`)).toBe(true);
    expect(canDownload(`https://e.com/a.${type.toUpperCase()}?size=1.5&x=/b.html#page=2`)).toBe(true);
  });

  it.each([
    'https://e.com/',
    'https://e.com/a.html',
    'https://e.com/a.tiff',
    // Chrome lets no extension save these.
    'https://e.com/a.url',
    'https://e.com/a.lnk',
    'https://e.com/a.scf',
    'https://e.com/a.local',
    'https://e.com/png',
    'https://e.com/a.png/',
    'https://e.com/a?file=b.png',
    'https://e.com/a#b.png',
    'https://e.png',
    '',
  ])('refuses %s', (url) => {
    expect(canDownload(url)).toBe(false);
  });
});
