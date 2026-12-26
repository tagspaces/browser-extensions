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

// What is captured for a window that asks for title and tags before saving.
import type { CapturedPage, ClipRequest } from '../shared/types';
import {
  chooseImageName,
  clickedLink,
  CONTENT_TIMEOUT,
  expectImageOnDisk,
  inTime,
  isOnDisk,
  makeComplete,
  makeFullScreenshot,
  makeImage,
  makeScreenshot,
  NAME_TIMEOUT,
  pictureOf,
  readContent,
  type Finished,
  type Job,
} from './actions';
import { readPage } from './page-reader';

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
      const page = await inTime(job, () => readContent(job), CONTENT_TIMEOUT);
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
