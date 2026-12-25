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

import { buildFileName, geoTagFromUrl, toHtmlBookmark, toUrlShortcut } from '@tagspaces/clip-core';
import { toBase64 } from '../shared/base64';
import type { Settings } from '../shared/settings';
import {
  ClipError,
  type CapturedPage,
  type ClipAction,
  type ClipRequest,
  type ClipSource,
} from '../shared/types';
import type { ReadyFile, Workspace } from '../workspace/workspace';
import type { SaveOptions, Writer } from '../writer/writer';
import { missingAccess } from './access';
import { captureMhtml, savePdf } from './complete-page';
import {
  expectPage,
  findLinkText,
  readBlobImage,
  readFieldSelection,
  readPage,
} from './page-reader';
import { captureFullPage, captureVisible } from './screenshots';

/** One request and what is needed to carry it out. */
export interface Job {
  request: ClipRequest;
  settings: Settings;
  options: SaveOptions;
  workspace: Workspace;
  writer: Writer;
  /** The page captured before, if any. */
  captured?: CapturedPage;
  /** The tab's address and title when the job started. */
  tab: { url: string; title: string };
  /** What the workspace keeps for this job. Freed at its end at the latest. */
  held: Set<string>;
  /** Another job takes the place of this one, unless it has its page by then. */
  signal?: AbortSignal;
  /** Frees all of that. Never rejects. */
  releaseHeld(): Promise<void>;
}

export interface Outcome {
  outcome: 'saved' | 'cancelled';
  fileName: string;
}

/** A finished file, and the name it is to get. */
interface Finished {
  file: ReadyFile;
  name: FileName;
  /** The page it was made of, as the workspace has it. */
  page?: string;
}

/** What is saved. Address and title are of one moment, so they belong together. */
interface Shown {
  url: string;
  title: string;
  /** Of the page in the workspace, if it could be read. */
  id?: string;
  screenshot?: string;
}

interface FileName {
  title: string;
  /** The title has no extension that would have to be cut off. */
  wholeTitle?: boolean;
  tags: string[];
}

// How long a page may take to be read: if its content is wanted, and if only its title
// and tags are, which the tab can stand in for. A page may never finish loading.
const CONTENT_TIMEOUT = 2 * 60_000;
export const NAME_TIMEOUT = 5_000;

const ACTIONS: Record<ClipAction, (job: Job) => Promise<Outcome>> = {
  html: (job) => saveContent(job, 'html'),
  markdown: (job) => saveContent(job, 'markdown'),
  bookmark: saveBookmark,
  complete: (job) =>
    import.meta.env.BROWSER === 'firefox' ? savePageAsPdf(job) : saveFinished(job, makeComplete),
  screenshot: (job) => saveFinished(job, makeScreenshot),
  fullScreenshot: (job) => saveFinished(job, makeFullScreenshot),
  image: (job) => (isOnDisk(job) ? saveImageOnDisk(job) : saveFinished(job, makeImage)),
  linkBookmark: saveLinkBookmark,
  download: saveShownFile,
};

/** Does what a request asks for. */
export async function carryOut(job: Job): Promise<Outcome> {
  const { action, captured } = job.request;
  if (!Object.hasOwn(ACTIONS, action))
    throw new ClipError('convertFailed', new Error(`Nothing is known of "${action}"`));
  return captured?.kind === 'file' ? saveCapturedFile(job) : ACTIONS[action](job);
}

async function saveContent(job: Job, as: 'html' | 'markdown'): Promise<Outcome> {
  const { settings, workspace } = job;
  const page = await readShown(job, () => readContent(job.request));
  const screenshot = as === 'html' ? await pictureOf(job, page, 90) : undefined;
  const name = await chooseName(job, page);
  const file = await workspace.convert(page.id, {
    as,
    content: job.request.content ?? 'auto',
    tags: name.tags,
    embedImages: settings.enableImageDataUrl,
    frontMatter: settings.enableFrontMatter,
    screenshot,
    createdWith: createdWith(),
    incognito: job.options.incognito,
  });
  return writeFile(job, file, name);
}

/** The page, with what is selected in it only if that may be wanted. */
const readContent = ({ source, content = 'auto' }: ClipRequest): Promise<CapturedPage> =>
  content === 'selection'
    ? readWithSelection(source)
    : readPage(source, { selection: content === 'auto' });

async function saveBookmark(job: Job): Promise<Outcome> {
  const page = await readIfPossible(job);
  const screenshot = await pictureOf(job, page, 95);
  const name = await chooseName(job, page);
  const { title, url } = page;
  return writeFile(job, await makeBookmark(job.workspace, { title, url, screenshot }), name);
}

/** The file of a bookmark, in the format that this browser can save. */
async function makeBookmark(
  workspace: Workspace,
  bookmark: { title: string; url: string; screenshot?: string },
): Promise<ReadyFile> {
  const put = async (content: string, extension: string) =>
    workspace.putFile({ base64: await toBase64(new Blob([content])), mime: '', extension });
  // Firefox refuses every file name that ends in .url.
  if (import.meta.env.BROWSER !== 'firefox') return put(toUrlShortcut(bookmark), 'url');
  const clippedAt = new Date().toISOString();
  return put(toHtmlBookmark({ ...bookmark, createdWith: createdWith(), clippedAt }), 'html');
}

async function saveFinished(job: Job, make: (job: Job) => Promise<Finished>): Promise<Outcome> {
  const { file, name } = await make(job);
  return writeFile(job, file, name);
}

/** What a window was opened for, under the name chosen there. */
async function saveCapturedFile(job: Job): Promise<Outcome> {
  const { action, captured, title = '', tags = [] } = job.request;
  const file = await job.workspace.claimFile(captured!.id);
  // The writer frees it, once it is saved.
  job.held.delete(file.id);
  return writeFile(job, file, { title, tags, wholeTitle: action === 'image' });
}

async function savePageAsPdf(job: Job): Promise<Outcome> {
  const page = await readWhole(job);
  const fileName = buildFileName({ ...(await chooseName(job, page)), extension: 'pdf' });
  return { outcome: await savePdf(job.request.source.tabId, page.url, fileName), fileName };
}

/** An MHTML file. */
async function makeComplete(job: Job): Promise<Finished> {
  const page = await readWhole(job);
  const name = await chooseName(job, page);
  const file = await captureMhtml(job.request.source.tabId, page.url, job.workspace);
  return { file, name, page: page.id };
}

/** Read also if the name is known: only that shows whether there is a page at all. */
const readWhole = (job: Job) =>
  readShown(job, () => readPage(job.request.source, { selection: false }));

/** A picture of the visible area. */
async function makeScreenshot(job: Job): Promise<Finished> {
  const { screenshotFormat: format, screenshotQuality: quality } = job.settings;
  const page = await readIfPossible(job);
  // Browsers capture as JPEG or PNG. Anything else is made from the one without loss.
  const picture = await takePicture(
    job,
    page,
    format === 'jpeg' ? { format, quality } : { format: 'png' },
  );
  const name = await chooseScreenshotName(job, page);
  return { file: await job.workspace.encodeScreenshot(picture, format, quality), name };
}

/** A picture of the whole page, from top to bottom. */
async function makeFullScreenshot(job: Job): Promise<Finished> {
  const { settings, workspace } = job;
  const { source } = job.request;
  const page = await readIfPossible(job);
  const name = await chooseScreenshotName(job, page);
  // Only the name was needed. If the background is stopped during the capture, nobody
  // would free the page.
  await job.releaseHeld();
  // It checks the page itself, as the address may change while it is scrolled.
  const id = await captureFullPage(source, workspace, page.url);
  job.held.add(id);
  const { screenshotFormat, screenshotQuality } = settings;
  return { file: await workspace.finishStitch(id, screenshotFormat, screenshotQuality), name };
}

/** The file that the tab shows instead of a page, such as an image. */
async function saveShownFile(job: Job): Promise<Outcome> {
  const page = await readIfPossible(job);
  const extension = /\.([a-z0-9]+)$/i.exec(new URL(page.url).pathname)?.[1] ?? '';
  const name = await chooseName(job, page);
  const fileName = buildFileName({ ...name, extension: extension.toLowerCase() });
  return { outcome: await job.writer.writeUrl(page.url, fileName, job.options), fileName };
}

/** The image that was clicked, as it is. */
async function makeImage(job: Job): Promise<Finished> {
  const name = await chooseImageName(job);
  return { file: await loadImage(job), name };
}

async function chooseImageName(job: Job): Promise<FileName> {
  const { request, settings, tab } = job;
  const ownTitle = titleOfImage(request.source.targetUrl ?? '');
  // Most of the time the page is not needed.
  const page = ownTitle && !settings.enableAutoTagging ? tab : await readIfPossible(job);
  const chosen = await chooseName(job, page);
  // The page's title may end like a file name.
  const wholeTitle = !!(request.title ?? ownTitle);
  return { ...chosen, title: request.title ?? (ownTitle || chosen.title), wholeTitle };
}

const isOnDisk = ({ request }: Job) => /^file:/i.test(request.source.targetUrl ?? '');

/** No page of the extension can load these, so the browser copies the file. */
async function saveImageOnDisk(job: Job): Promise<Outcome> {
  const { targetUrl = '' } = job.request.source;
  const extension = await expectImageOnDisk(job);
  const fileName = buildFileName({ ...(await chooseImageName(job)), extension });
  return { outcome: await job.writer.writeUrl(targetUrl, fileName, job.options), fileName };
}

/** Returns its extension. */
async function expectImageOnDisk({ request, captured, tab }: Job): Promise<string> {
  const { targetUrl = '' } = request.source;
  const extension = IMAGE_FILE.exec(new URL(targetUrl).pathname)?.[1];
  // The address comes from the page: only a local one may name local files.
  if (!extension || !/^file:/i.test((captured ?? tab).url)) throw new ClipError('imageFailed');
  const missing = await missingAccess(targetUrl);
  if (missing) throw new ClipError(missing);
  return extension.toLowerCase();
}

const IMAGE_FILE = /\.(apng|avif|bmp|gif|heic|heif|ico|jfif|jpe?g|jxl|png|svg|tiff?|webp)$/i;

async function loadImage({ request: { source }, tab, workspace, options }: Job): Promise<ReadyFile> {
  let address = source.targetUrl ?? '';
  try {
    if (/^blob:/i.test(address)) address = await readBlobImage(source);
    if (!/^(https?|data):/i.test(address)) throw new Error('Not an address to load from');
    return await workspace.fetchImage(address, { incognito: options.incognito });
  } catch (error) {
    // Only the page had it, so that may be the reason.
    if (/^blob:/i.test(address)) await expectPage(source.tabId, tab.url);
    throw new ClipError((await missingAccess(address)) ?? 'imageFailed', error);
  }
}

/** The name in the address of an image. Empty if there is none that says anything. */
function titleOfImage(url: string): string {
  if (!/^(https?|file):/i.test(url)) return '';
  const last = new URL(url).pathname.split('/').at(-1)!;
  return decoded(last)
    .replace(/\.[a-z][a-z0-9]{1,4}$/i, '')
    .trim();
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text; // a stray "%"
  }
}

/** A bookmark of the link that was clicked. The tags of the page say nothing about it. */
async function saveLinkBookmark(job: Job): Promise<Outcome> {
  const { title, tags } = job.request;
  const link = job.captured ?? (await clickedLink(job));
  const geoTag = geoTagFromUrl(link.url);
  const name = {
    title: title ?? link.title,
    wholeTitle: true,
    tags: tags ?? (geoTag ? [geoTag] : []),
  };
  const { url } = link;
  return writeFile(job, await makeBookmark(job.workspace, { title: link.title, url }), name);
}

async function clickedLink({ request, tab }: Job): Promise<{ url: string; title: string }> {
  const { source } = request;
  const { targetUrl: url = '' } = source;
  // A website could hide a program on some other computer behind a harmless text.
  if (/^file:/i.test(url) && !/^file:/i.test(tab.url)) throw new ClipError('localLink');
  const text = source.linkText?.replace(/\s+/g, ' ').trim() || (await findLinkText(source));
  return { url, title: text };
}

// ----------------------------------------------------------------- for a window

/** What a window shows and saves. The workspace holds it, and the job until it ends. */
export interface Captured {
  /** For saving it. Without a title and tags, they are those of the page. */
  request: ClipRequest;
  /** The ID of the page to show, if a file is saved. */
  page?: string;
}

/**
 * Does everything a request asks for that needs the tab, as far as the title and the tags
 * don't matter. Very long addresses are only in what the workspace holds.
 */
export async function captureForWindow(job: Job): Promise<Captured> {
  const { request, workspace, held } = job;
  const { action, content } = request;
  const { tabId, windowId, targetUrl } = request.source;
  const source = { tabId, windowId, incognito: job.options.incognito };
  const rest = { action, source, ...(content && { content }) };

  const holdPage = async (page: CapturedPage): Promise<Captured> => {
    const id = await workspace.putPage(page);
    held.add(id);
    return { request: { ...rest, captured: { id, kind: 'page' } } };
  };
  const holdFile = async (make: (job: Job) => Promise<Finished>): Promise<Captured> => {
    const { file, name, page } = await make(job);
    held.add(file.id);
    const { title, tags } = name;
    return { request: { ...rest, captured: { id: file.id, kind: 'file' }, title, tags }, page };
  };

  switch (action) {
    case 'html':
    case 'markdown': {
      const page = await inTime(job, () => readContent(request), CONTENT_TIMEOUT);
      return holdPage(action === 'html' ? await withPicture(job, page) : page);
    }
    case 'bookmark': {
      const page = await inTime(job, () => readPage(source, { selection: false }), NAME_TIMEOUT)
        // The tab has all that is needed.
        .catch(() => ({ ...job.tab, html: '' }));
      return holdPage(await withPicture(job, page, 95));
    }
    case 'linkBookmark':
      return holdPage({ ...(await clickedLink(job)), html: '' });
    case 'image': {
      if (!isOnDisk(job)) return holdFile(makeImage);
      await expectImageOnDisk(job);
      const { title, tags } = await chooseImageName(job);
      const captured = await holdPage({ ...job.tab, html: '' });
      return { request: { ...captured.request, source: { ...source, targetUrl }, title, tags } };
    }
    case 'complete':
      return holdFile(makeComplete);
    case 'screenshot':
      return holdFile(makeScreenshot);
    case 'fullScreenshot':
      return holdFile(makeFullScreenshot);
    default:
      throw new Error(`Nobody asks before "${action}"`);
  }
}

/**
 * The page with the picture to embed, if one is wanted and can be taken soon. Otherwise,
 * saving tries again.
 */
export async function withPicture(
  job: Job,
  page: CapturedPage,
  quality = 90,
): Promise<CapturedPage> {
  const take = () => pictureOf(job, page, quality);
  const screenshot = await inTime(job, take, NAME_TIMEOUT).catch(() => undefined);
  return { ...page, screenshot };
}

// --------------------------------------------------------------- what all have in common

/** The page captured before, or else what the tab shows now. */
async function readShown(
  job: Job,
  read: () => Promise<CapturedPage>,
  timeout = CONTENT_TIMEOUT,
): Promise<Shown & { id: string }> {
  const { request, captured, held, workspace } = job;
  if (captured) return { ...captured, id: request.captured!.id };
  const page = await inTime(job, read, timeout);
  const id = await workspace.putPage(page);
  held.add(id);
  return { ...page, id };
}

/** Reading a page that is still loading can take for ever. */
export async function inTime<T>(
  { signal }: Job,
  read: () => Promise<T>,
  timeout: number,
): Promise<T> {
  signal?.throwIfAborted();
  let timer: ReturnType<typeof setTimeout>;
  const givenUp = new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
    timer = setTimeout(
      () => reject(new ClipError('captureFailed', new Error('The page does not answer'))),
      timeout,
    );
  });
  return Promise.race([read(), givenUp]).finally(() => clearTimeout(timer));
}

/**
 * The page with what is selected in it, also in a text field. Never without. What was
 * selected is there already, so it doesn't wait for the rest of the page.
 */
async function readWithSelection(source: ClipSource): Promise<CapturedPage> {
  const page = await readPage(source, { selection: true, atOnce: true });
  const selectionHtml = page.selectionHtml ?? (await readFieldSelection(source));
  // Otherwise it would become the whole page.
  if (!selectionHtml) throw new ClipError('convertFailed', new Error('Nothing is selected'));
  return { ...page, selectionHtml };
}

/** For what can be saved without reading the page. */
async function readIfPossible(job: Job): Promise<Shown> {
  const { title, tags } = job.request;
  // Reading would wait for a page that is still loading.
  if (!job.captured && title !== undefined && tags !== undefined) return job.tab;
  // Its title and tags are those of the whole page, also if a frame was clicked.
  const source = { ...job.request.source, frameId: undefined };
  const read = () => readPage(source, { selection: false });
  try {
    return await readShown(job, read, NAME_TIMEOUT);
  } catch {
    job.signal?.throwIfAborted();
    return job.tab;
  }
}

/** The title and tags the user has chosen, else those of the page. */
async function chooseName({ request, settings, workspace }: Job, page: Shown): Promise<FileName> {
  const { title, tags } = request;
  if (title !== undefined && tags !== undefined) return { title, tags };
  const known = { title: page.title, tags: [], geoTag: geoTagFromUrl(page.url) };
  // A bookmark needs nothing more, and for the rest converting reports the problem.
  const found = page.id ? await workspace.inspect(page.id).catch(() => known) : known;
  const pageTags = settings.enableAutoTagging ? found.tags : [];
  return {
    title: title ?? found.title,
    tags: tags ?? [...(found.geoTag ? [found.geoTag] : []), ...pageTags],
  };
}

/** The chosen name with the tags of a screenshot: its kind, the site and the day. */
async function chooseScreenshotName(job: Job, page: Shown): Promise<FileName> {
  const { title, tags } = await chooseName(job, page);
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  const date = day.map((part) => String(part).padStart(2, '0')).join('');
  return { title, tags: [...tags, 'screenshot', siteOf(page.url), date] };
}

/** Empty for a file. Empty tags are left out of the name. */
function siteOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return '';
  }
}

async function writeFile(job: Job, file: ReadyFile, name: FileName): Promise<Outcome> {
  // The page is not needed any more, and a Save As window may stay open for long.
  // The writer frees the file.
  await job.releaseHeld();
  const fileName = buildFileName({ ...name, extension: file.extension });
  return { outcome: await job.writer.writeFile(file, fileName, job.options), fileName };
}

/** The picture to embed, if that setting is on. A failure is no reason not to save the page. */
async function pictureOf(job: Job, page: Shown, quality: number): Promise<string | undefined> {
  if (!job.settings.enableScreenshotEmbedding) return undefined;
  if (page.screenshot) return page.screenshot;
  return takePicture(job, page, { format: 'jpeg', quality }).catch((error: unknown) => {
    console.warn('The page is saved without a picture', error);
    return undefined;
  });
}

/** A picture of the tab as a `data:` URL, if it shows that page before and after. */
async function takePicture(
  { request: { source } }: Job,
  page: Shown,
  options: Parameters<typeof captureVisible>[1],
): Promise<string> {
  await expectPage(source.tabId, page.url);
  const picture = await captureVisible(source, options);
  await expectPage(source.tabId, page.url);
  return picture;
}

/** The program and the browser, as saved pages and bookmarks name them. */
function createdWith(): string {
  return `TagSpaces Web Clipper (${browserName()})`;
}

function browserName(): string {
  if (import.meta.env.BROWSER === 'firefox') return 'Firefox';
  if (import.meta.env.BROWSER === 'safari') return 'Safari';
  return navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome';
}
