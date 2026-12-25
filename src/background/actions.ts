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

import { buildFileName, geoTagFromUrl, toUrlShortcut } from '@tagspaces/clip-core';
import { browser } from 'wxt/browser';
import { toBase64 } from '../shared/base64';
import type { Settings } from '../shared/settings';
import type { CapturedPage, ClipAction, ClipRequest } from '../shared/types';
import type { ReadyFile, Workspace } from '../workspace/workspace';
import type { SaveOptions, Writer } from '../writer/writer';
import { captureMhtml, savePdf } from './complete-page';
import { readPage } from './page-reader';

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
  /** The page's address. */
  url: string;
  /** Keeps a page in the workspace until the job ends. */
  hold(page: CapturedPage): Promise<string>;
  /** Frees all pages of this job. Never rejects. */
  releaseHeld(): Promise<void>;
}

export interface Outcome {
  outcome: 'saved' | 'cancelled';
  fileName: string;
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
  download: saveShownFile,
};

async function saveContent(job: Job, as: 'html' | 'markdown'): Promise<Outcome> {
  const { request, settings, workspace } = job;
  const { content = 'auto' } = request;
  const id = await holdPage(job, content === 'auto' || content === 'selection');
  const screenshot = as === 'html' ? await pictureOf(job, 90) : undefined;
  const name = await chooseName(job, () => workspace.inspect(id));
  const file = await workspace.convert(id, {
    as,
    content,
    tags: name.tags,
    embedImages: settings.enableImageDataUrl,
    frontMatter: settings.enableFrontMatter,
    screenshot,
    browserName: browserName(),
  });
  return writeFile(job, file, name);
}

async function saveBookmark(job: Job): Promise<Outcome> {
  const screenshot = await pictureOf(job, 95);
  const name = await chooseNameAnyway(job);
  const base64 = await toBase64(new Blob([toUrlShortcut({ url: job.url, screenshot })]));
  const file = await job.workspace.putFile({ base64, mime: '', extension: 'url' });
  return writeFile(job, file, name);
}

/** An MHTML file, or in Firefox a PDF. */
async function saveComplete(job: Job): Promise<Outcome> {
  const { source } = job.request;
  const name = await chooseNameAnyway(job);
  if (import.meta.env.BROWSER === 'firefox') {
    const fileName = buildFileName({ ...name, extension: 'pdf' });
    return { outcome: await savePdf(source, fileName), fileName };
  }
  return writeFile(job, await captureMhtml(source, job.workspace), name);
}

/** The file that the tab shows instead of a page, such as an image. */
async function saveShownFile(job: Job): Promise<Outcome> {
  const extension = /\.([a-z0-9]+)$/i.exec(new URL(job.url).pathname)?.[1] ?? '';
  const name = await chooseNameAnyway(job);
  const fileName = buildFileName({ ...name, extension: extension.toLowerCase() });
  return { outcome: await job.writer.writeUrl(job.url, fileName, job.options), fileName };
}

/** Reads the page, unless that was done before. */
async function holdPage({ request, captured, hold }: Job, selection: boolean): Promise<string> {
  if (captured) return request.captured!.id;
  return hold(await readPage(request.source, { selection }));
}

/** The title and tags the user has chosen, else those of the page. */
async function chooseName(
  { request, settings }: Job,
  inspect: () => Promise<FileName & { geoTag?: string }>,
): Promise<FileName> {
  const { title, tags } = request;
  if (title !== undefined && tags !== undefined) return { title, tags };
  const page = await inspect();
  const pageTags = settings.enableAutoTagging ? page.tags : [];
  return {
    title: title ?? page.title,
    tags: tags ?? [...(page.geoTag ? [page.geoTag] : []), ...pageTags],
  };
}

/** For what can be saved without reading the page. */
function chooseNameAnyway(job: Job): Promise<FileName> {
  return chooseName(job, async () => {
    try {
      return await job.workspace.inspect(await holdPage(job, false));
    } catch {
      const { title } = job.captured ?? job.tab;
      return { title, tags: [], geoTag: geoTagFromUrl(job.url) };
    }
  });
}

async function writeFile(job: Job, file: ReadyFile, name: FileName): Promise<Outcome> {
  // The page is not needed any more, and a Save As window may stay open for long.
  // The writer frees the file.
  await job.releaseHeld();
  const fileName = buildFileName({ ...name, extension: file.extension });
  return { outcome: await job.writer.writeFile(file, fileName, job.options), fileName };
}

/** The picture to embed, if that setting is on. */
async function pictureOf(job: Job, quality: number): Promise<string | undefined> {
  if (!job.settings.enableScreenshotEmbedding) return undefined;
  return job.captured?.screenshot ?? (await takePicture(job.request.source.tabId, job.url, quality));
}

/** A picture of the tab as a `data:` URL, or nothing if it is not the one on screen. */
async function takePicture(
  tabId: number,
  url: string,
  quality: number,
): Promise<string | undefined> {
  const windowOnScreen = async () => {
    const tab = await browser.tabs.get(tabId);
    return tab.active && tab.url === url ? tab.windowId : undefined;
  };
  try {
    const windowId = await windowOnScreen();
    if (windowId === undefined) return undefined;
    const taken = await browser.tabs.captureVisibleTab(windowId, { format: 'jpeg', quality });
    // The user may have gone to another tab or page just before.
    return (await windowOnScreen()) === windowId ? taken : undefined;
  } catch (error) {
    console.warn('The page is saved without a picture', error);
    return undefined;
  }
}

/** As it is written into saved pages. */
function browserName(): string {
  if (import.meta.env.BROWSER === 'firefox') return 'Firefox';
  if (import.meta.env.BROWSER === 'safari') return 'Safari';
  return navigator.userAgent.includes('Edg/') ? 'Edge' : 'Chrome';
}
