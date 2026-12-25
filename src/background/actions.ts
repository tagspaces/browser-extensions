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
import type { CapturedPage, ClipAction, ClipRequest } from '../shared/types';
import type { ReadyFile, Workspace } from '../workspace/workspace';
import type { SaveOptions, Writer } from '../writer/writer';
import { captureMhtml, savePdf } from './complete-page';
import { expectPage, readPage } from './page-reader';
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
  tags: string[];
}

/** Carries out each action. One without a function cannot be saved yet. */
export const ACTIONS: Partial<Record<ClipAction, (job: Job) => Promise<Outcome>>> = {
  html: (job) => saveContent(job, 'html'),
  markdown: (job) => saveContent(job, 'markdown'),
  bookmark: saveBookmark,
  complete: saveComplete,
  screenshot: saveScreenshot,
  fullScreenshot: saveFullScreenshot,
  download: saveShownFile,
};

async function saveContent(job: Job, as: 'html' | 'markdown'): Promise<Outcome> {
  const { settings, workspace } = job;
  const { content = 'auto' } = job.request;
  const page = await readShown(job, content === 'auto' || content === 'selection');
  const screenshot = as === 'html' ? await pictureOf(job, page, 90) : undefined;
  const name = await chooseName(job, page);
  const file = await workspace.convert(page.id, {
    as,
    content,
    tags: name.tags,
    embedImages: settings.enableImageDataUrl,
    frontMatter: settings.enableFrontMatter,
    screenshot,
    createdWith: createdWith(),
  });
  return writeFile(job, file, name);
}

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

/** An MHTML file, or in Firefox a PDF. */
async function saveComplete(job: Job): Promise<Outcome> {
  const { tabId } = job.request.source;
  // Read also if the name is known: only that shows whether there is a page at all.
  const page = await readShown(job, false);
  const name = await chooseName(job, page);
  if (import.meta.env.BROWSER === 'firefox') {
    const fileName = buildFileName({ ...name, extension: 'pdf' });
    return { outcome: await savePdf(tabId, page.url, fileName), fileName };
  }
  return writeFile(job, await captureMhtml(tabId, page.url, job.workspace), name);
}

/** A picture of the visible area. */
async function saveScreenshot(job: Job): Promise<Outcome> {
  const { screenshotFormat: format, screenshotQuality: quality } = job.settings;
  const page = await readIfPossible(job);
  // Browsers capture as JPEG or PNG. Anything else is made from the one without loss.
  const picture = await takePicture(
    job,
    page,
    format === 'jpeg' ? { format, quality } : { format: 'png' },
  );
  const name = await chooseScreenshotName(job, page);
  return writeFile(job, await job.workspace.encodeScreenshot(picture, format, quality), name);
}

/** A picture of the whole page, from top to bottom. */
async function saveFullScreenshot(job: Job): Promise<Outcome> {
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
  return writeFile(job, await workspace.finishStitch(id, screenshotFormat, screenshotQuality), name);
}

/** The file that the tab shows instead of a page, such as an image. */
async function saveShownFile(job: Job): Promise<Outcome> {
  const page = await readIfPossible(job);
  const extension = /\.([a-z0-9]+)$/i.exec(new URL(page.url).pathname)?.[1] ?? '';
  const name = await chooseName(job, page);
  const fileName = buildFileName({ ...name, extension: extension.toLowerCase() });
  return { outcome: await job.writer.writeUrl(page.url, fileName, job.options), fileName };
}

/** The page captured before, or else what the tab shows now. */
async function readShown(job: Job, selection: boolean): Promise<Shown & { id: string }> {
  const { request, captured, held, workspace } = job;
  if (captured) return { ...captured, id: request.captured!.id };
  const page = await unlessReplaced(job, () => readPage(request.source, { selection }));
  const id = await workspace.putPage(page);
  held.add(id);
  return { ...page, id };
}

/** Reading a page that is still loading can take for ever. */
async function unlessReplaced<T>({ signal }: Job, read: () => Promise<T>): Promise<T> {
  signal?.throwIfAborted();
  const replaced = new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  return Promise.race([read(), replaced]);
}

/** For what can be saved without reading the page. */
async function readIfPossible(job: Job): Promise<Shown> {
  const { title, tags } = job.request;
  // Reading would wait for a page that is still loading.
  if (!job.captured && title !== undefined && tags !== undefined) return job.tab;
  try {
    return await readShown(job, false);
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
