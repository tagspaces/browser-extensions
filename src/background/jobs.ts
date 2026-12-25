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

import { closeWorkspaceIfIdle, getWorkspace } from '#workspace-host';
import { buildFileName, geoTagFromUrl, toUrlShortcut } from '@tagspaces/clip-core';
import type { PageInspection } from '@tagspaces/clip-core';
import { browser } from 'wxt/browser';
import { toBase64 } from '../shared/base64';
import { loadSettings } from '../shared/settings';
import { ClipError, type ClipRequest, type JobResult } from '../shared/types';
import type { ReadyFile, Workspace } from '../workspace/workspace';
import { getWriter, type SaveOptions, type Writer } from '../writer/writer';
import { captureMhtml, savePdf } from './complete-page';
import { readPage } from './page-reader';

/** What a job works with. Tests bring their own. */
export interface JobParts {
  workspace: Workspace;
  closeWorkspaceIfIdle(): Promise<void>;
  writer: Writer;
}

/** Saves what is asked for. Never rejects. */
export async function runJob(
  request: ClipRequest,
  parts: JobParts = { workspace: getWorkspace(), closeWorkspaceIfIdle, writer: getWriter() },
): Promise<JobResult> {
  const letSleep = keepAwake();
  // Pages and files of this job that the workspace holds
  const held = new Set<string>();
  if (request.captured) held.add(request.captured.id);
  try {
    return await save(request, parts, held);
  } catch (error) {
    // The result only has a code.
    console.warn(`Saving failed (${request.action})`, error);
    return { ok: false, error: error instanceof ClipError ? error.code : 'convertFailed' };
  } finally {
    await releaseAll(held, parts.workspace);
    // If it stays open, the next job closes it.
    await parts.closeWorkspaceIfIdle().catch(() => {});
    letSleep();
  }
}

/** Never rejects: the result of a job does not depend on it. */
async function releaseAll(held: Set<string>, workspace: Workspace): Promise<void> {
  for (const id of held) {
    held.delete(id);
    await workspace.release(id).catch((error: unknown) => {
      console.warn('Captured content could not be released', error);
    });
  }
}

// Chrome stops the background after 30 s without an event or a call to the
// browser. So does Firefox, and pages, files and their addresses are lost with it.
const CALL_EVERY = 20_000;

/** Keeps the background running until the returned function is called. */
function keepAwake(): () => void {
  const timer = setInterval(() => void browser.runtime.getPlatformInfo(), CALL_EVERY);
  return () => clearInterval(timer);
}

async function save(
  request: ClipRequest,
  { workspace, writer }: JobParts,
  held: Set<string>,
): Promise<JobResult> {
  const { action, source, captured, content = 'auto' } = request;
  const settings = await loadSettings();
  const readBefore =
    captured?.kind === 'page' ? await workspace.getPage(captured.id) : undefined;
  const tab = await browser.tabs.get(source.tabId).catch((error: unknown) => {
    // Not needed for a page that was read before.
    if (readBefore) return undefined;
    throw error;
  });
  const url = readBefore?.url ?? tab?.url ?? '';
  const options: SaveOptions = {
    subfolder: settings.downloadSubfolder,
    ask: settings.alwaysAskWhereToSave,
    // If the tab is gone, it may have been a private one.
    incognito: tab?.incognito ?? (await browser.extension.isAllowedIncognitoAccess()),
  };

  /** Reads the page, unless that was done before. */
  async function holdPage(selection: boolean): Promise<string> {
    if (readBefore) return captured!.id;
    const id = await workspace.putPage(await readPage(source, { selection }));
    held.add(id);
    return id;
  }

  /** The title and tags the user has chosen, else those of the page. */
  async function chooseName(inspect: () => Promise<PageInspection>) {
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
  const chooseNameAnyway = () =>
    chooseName(async () => {
      try {
        return await workspace.inspect(await holdPage(false));
      } catch {
        const title = readBefore?.title ?? tab?.title ?? '';
        return { readable: false, title, tags: [], geoTag: geoTagFromUrl(url) };
      }
    });

  const picture = async (quality: number) =>
    settings.enableScreenshotEmbedding
      ? (readBefore?.screenshot ?? (await takePicture(source.tabId, url, quality)))
      : undefined;

  const result = (outcome: 'saved' | 'cancelled', fileName: string): JobResult =>
    outcome === 'saved' ? { ok: true, fileName } : { ok: false, error: 'cancelled' };

  async function write(file: ReadyFile, name: { title: string; tags: string[] }) {
    // The page is not needed any more, and a Save As window may stay open for long.
    // The writer frees the file.
    await releaseAll(held, workspace);
    const fileName = buildFileName({ ...name, extension: file.extension });
    return result(await writer.writeFile(file, fileName, options), fileName);
  }

  switch (action) {
    case 'html':
    case 'markdown': {
      const id = await holdPage(content === 'auto' || content === 'selection');
      const screenshot = action === 'html' ? await picture(90) : undefined;
      const name = await chooseName(() => workspace.inspect(id));
      const file = await workspace.convert(id, {
        as: action,
        content,
        tags: name.tags,
        embedImages: settings.enableImageDataUrl,
        frontMatter: settings.enableFrontMatter,
        screenshot,
        browserName: browserName(),
      });
      return write(file, name);
    }
    case 'bookmark': {
      const screenshot = await picture(95);
      const name = await chooseNameAnyway();
      const shortcut = new Blob([toUrlShortcut({ url, screenshot })]);
      const base64 = await toBase64(shortcut);
      return write(await workspace.putFile({ base64, mime: '', extension: 'url' }), name);
    }
    case 'complete': {
      const name = await chooseNameAnyway();
      if (import.meta.env.BROWSER === 'firefox') {
        const fileName = buildFileName({ ...name, extension: 'pdf' });
        return result(await savePdf(source, fileName), fileName);
      }
      return write(await captureMhtml(source, workspace), name);
    }
    case 'download': {
      const extension = /\.([a-z0-9]+)$/i.exec(new URL(url).pathname)?.[1] ?? '';
      const name = await chooseNameAnyway();
      const fileName = buildFileName({ ...name, extension: extension.toLowerCase() });
      return result(await writer.writeUrl(url, fileName, options), fileName);
    }
    default:
      throw new ClipError('convertFailed', new Error(`"${action}" cannot be saved yet`));
  }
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
