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


import { inspectPage, NoContentError, toHtml, toMarkdown } from '@tagspaces/clip-core';
import type { ClipOptions, ContentChoice, PageInspection } from '@tagspaces/clip-core';
import { fromBase64, toBase64, toDataUrl } from '../shared/base64';
import type { Settings } from '../shared/settings';
import { ClipError, type CapturedPage } from '../shared/types';
import { limitForPage, loadFile, loadImage, type TimeLimit } from './load-image';
import { createStitch, encodeDataUrl, type Encoded, type Stitch } from './stitch';

/** A file held by the workspace. `url` works until the file is released. */
export interface ReadyFile {
  id: string;
  url: string;
  extension: string;
  size: number;
}

export interface ConvertOptions {
  as: 'html' | 'markdown';
  content: ContentChoice;
  tags: string[];
  embedImages: boolean;
  frontMatter: boolean;
  screenshot?: string;
  /** The program and the browser, as it is written into the file. */
  createdWith: string;
  /** Whether the page is from a private window. */
  incognito: boolean;
  /** Fail with `noContent` if there is nothing to see in the page. */
  mustHaveContent?: boolean;
}

/**
 * Holds captured pages and finished files in memory, and converts them. Every
 * argument and result is plain JSON, as calls may come from another page.
 */
export interface Workspace {
  /** Holds a page, but gives it up if nothing is done with it for 5 minutes. */
  putPage(page: CapturedPage): Promise<string>;
  /** Puts off when a page or a waiting file is given up. Unknown IDs are ignored. */
  keep(id: string): Promise<void>;
  getPage(id: string): Promise<CapturedPage>;
  inspect(id: string): Promise<PageInspection>;
  convert(id: string, options: ConvertOptions): Promise<ReadyFile>;
  /** With `expires`, it waits to be claimed, as after `letExpire`. */
  putFile(file: {
    base64: string;
    mime: string;
    extension: string;
    expires?: boolean;
  }): Promise<ReadyFile>;
  /** Files over 4.5 MB come in several parts, the first one by default. `count` is of these. */
  getFile(
    id: string,
    part?: number,
  ): Promise<{ base64: string; mime: string; extension: string; count: number }>;
  /** Makes one file of others, which are gone then. If one is missing, nothing changes. */
  joinFiles(
    ids: string[],
    options: { mime: string; extension: string; expires?: boolean },
  ): Promise<ReadyFile>;
  /**
   * From now on, a file is given up like a page. For one that waits for a window, which may
   * be closed before it has asked for it. Unknown IDs are ignored.
   */
  letExpire(id: string): Promise<void>;
  /** The file, for saving it. It stays until it is released, however long that takes. */
  claimFile(id: string): Promise<ReadyFile>;
  /** `incognito`: whether it is from a private window. */
  fetchImage(url: string, options: { incognito: boolean }): Promise<ReadyFile>;
  /**
   * Loads a file that a private window shows, without the cookies and the cache of the normal
   * ones. Fails with `saveFailed`, also if there is a web page in its place.
   */
  fetchPrivately(url: string, extension: string): Promise<ReadyFile>;
  /**
   * Makes a file of a picture. If the browser can't encode the format, it is a JPEG,
   * or else a PNG. The same goes for `finishStitch`.
   */
  encodeScreenshot(
    dataUrl: string,
    format: Settings['screenshotFormat'],
    quality: number,
  ): Promise<ReadyFile>;
  /**
   * Starts joining pictures. The size is that of the page, in CSS pixels. If nothing
   * more comes for 5 minutes, it is given up.
   */
  beginStitch(size: { width: number; height: number; dpr: number }): Promise<string>;
  /** Adds the picture of the screen at `y`. They have to come from top to bottom. */
  addTile(id: string, dataUrl: string, y: number): Promise<void>;
  /** Makes a file of the joined pictures, which are gone then. After a failure they are not. */
  finishStitch(
    id: string,
    format: Settings['screenshotFormat'],
    quality: number,
  ): Promise<ReadyFile>;
  /** Frees a page, a stitch or a file, and the file's address. Unknown IDs are ignored. */
  release(id: string): Promise<void>;
  /**
   * Nothing held, nothing running, no half-received message. It must not wait for
   * anything: a page that arrived meanwhile would be lost when the workspace closes.
   */
  isIdle(): Promise<boolean>;
}

// Chrome changes the extension of a download whose type it finds unsuitable.
const TYPES: Record<string, string> = {
  html: 'text/html',
  md: 'text/markdown',
  mhtml: 'application/octet-stream',
};

// The extension has the cookies and the cache of the normal windows, also when it works
// for a private one. The site must not see them then, nor the cache what is loaded.
const PRIVATELY: RequestInit = { credentials: 'omit', cache: 'no-store' };
// How long pages, stitches and waiting files stay without being used. The popup may have closed before
// it said what to do with its page, or the background may have been stopped in the middle
// of a capture. Between two parts of a picture it can only wait for a page that does not
// answer, which takes half a minute. A job keeps its page itself.
const UNUSED_TIMEOUT = 5 * 60_000;
// In Base64, a part and the call around it fit into one message. As this can be divided by
// 3, the parts can also be put together as text.
const PART_SIZE = 4_500_000;

export function createWorkspace(deps: { fetch: typeof fetch; now(): Date }): Workspace {
  const { fetch, now } = deps;
  const pages = new Map<string, CapturedPage>();
  const files = new Map<string, { ready: ReadyFile; blob: Blob }>();
  /** The files that nobody has claimed yet. */
  const waiting = new Set<string>();
  const stitches = new Map<string, Stitch>();
  const expiries = new Map<string, ReturnType<typeof setTimeout>>();
  let running = 0;

  const page = (id: string) => pages.get(id) ?? unknownContent(id);
  const file = (id: string) => files.get(id) ?? unknownContent(id);
  const stitch = (id: string) => stitches.get(id) ?? unknownContent(id);

  /** Keeps the workspace from being idle until the work is done. */
  async function busy<T>(work: () => Promise<T>): Promise<T> {
    running++;
    try {
      return await work();
    } finally {
      running--;
    }
  }

  const addFile = (content: BlobPart, extension: string, mime: string) =>
    addFileOf([content], extension, mime);

  function addFileOf(contents: BlobPart[], extension: string, mime: string): ReadyFile {
    const blob = new Blob(contents, { type: TYPES[extension] ?? mime });
    const ready = {
      id: crypto.randomUUID(),
      url: URL.createObjectURL(blob),
      extension,
      size: blob.size,
    };
    files.set(ready.id, { ready, blob });
    return ready;
  }

  const addPicture = ({ blob, extension, mime }: Encoded) => addFile(blob, extension, mime);

  function stopExpiry(id: string): void {
    clearTimeout(expiries.get(id));
    expiries.delete(id);
  }

  /** Frees a page, a stitch or a file. */
  function discard(id: string): void {
    stopExpiry(id);
    pages.delete(id);
    stitches.get(id)?.discard();
    stitches.delete(id);
    waiting.delete(id);
    const held = files.get(id);
    if (!held) return;
    URL.revokeObjectURL(held.ready.url);
    files.delete(id);
  }

  /** Gives it up if nothing is done with it for a while from now on. */
  function expire(id: string): void {
    stopExpiry(id);
    // It may have been released meanwhile.
    if (pages.has(id) || stitches.has(id) || waiting.has(id))
      expiries.set(id, setTimeout(() => discard(id), UNUSED_TIMEOUT));
  }

  /** From now on, a file expires until it is claimed. */
  function letExpire(id: string): void {
    if (files.has(id)) waiting.add(id);
    expire(id);
  }

  /** Works on something that does not expire meanwhile. */
  const using = <H, T>(id: string, find: (id: string) => H, work: (held: H) => Promise<T>) =>
    busy(async () => {
      const held = find(id);
      stopExpiry(id);
      try {
        return await work(held);
      } finally {
        expire(id);
      }
    });

  // As the old extension did. Chrome sends cookies where the extension has site access.
  const embeddableImage = async (url: string, limit: TimeLimit, incognito: boolean) => {
    const request = (signal: AbortSignal) => fetch(url, { signal, ...(incognito && PRIVATELY) });
    const { content, format } = await loadImage(request, limit);
    // If the format is not known here: the page showed it, so the browser may know it.
    return toDataUrl(format ? new Blob([content], { type: format.mime }) : content);
  };

  return {
    async putPage(captured) {
      const id = crypto.randomUUID();
      pages.set(id, captured);
      expire(id);
      return id;
    },
    keep: async (id) => expire(id),
    getPage: (id) => using(id, page, async (held) => held),
    inspect: (id) => using(id, page, async (held) => inspectPage(held)),
    convert: (id, options) =>
      using(id, page, async (source) => {
        let limit: TimeLimit | undefined;
        const clip: ClipOptions = {
          // The time starts with the first image.
          fetchImage: (url) =>
            embeddableImage(url, (limit ??= limitForPage()), options.incognito),
          content: options.content,
          embedImages: options.embedImages,
          fitImages: true,
          frontMatter: options.frontMatter,
          tags: options.tags,
          createdWith: options.createdWith,
          clippedAt: now().toISOString(),
          screenshot: options.screenshot,
          mustHaveContent: options.mustHaveContent,
        };
        try {
          return options.as === 'markdown'
            ? addFile(await toMarkdown(source, clip), 'md', '')
            : addFile(await toHtml(source, clip), 'html', '');
        } catch (error) {
          if (error instanceof NoContentError) throw new ClipError('noContent', error);
          if (error instanceof RangeError && /string length/i.test(error.message))
            throw new ClipError('tooLarge', error);
          throw error;
        } finally {
          limit?.end();
        }
      }),
    async putFile({ base64, mime, extension, expires }) {
      const ready = addFile(fromBase64(base64), extension, mime);
      if (expires) letExpire(ready.id);
      return ready;
    },
    getFile: (id, part = 0) =>
      using(id, file, async ({ ready, blob }) => ({
        base64: await toBase64(
          blob.slice(part * PART_SIZE, (part + 1) * PART_SIZE, blob.type),
        ),
        mime: blob.type,
        extension: ready.extension,
        count: Math.max(1, Math.ceil(blob.size / PART_SIZE)),
      })),
    async joinFiles(ids, { mime, extension, expires }) {
      const ready = addFileOf(ids.map((id) => file(id).blob), extension, mime);
      ids.forEach(discard);
      if (expires) letExpire(ready.id);
      return ready;
    },
    letExpire: async (id) => letExpire(id),
    async claimFile(id) {
      const { ready } = file(id);
      stopExpiry(id);
      waiting.delete(id);
      return ready;
    },
    fetchImage: (url, { incognito }) =>
      busy(async () => {
        try {
          const { content, format } = await loadImage(async (signal) => {
            // With cookies: the image may only be visible after a login.
            const access: RequestInit = incognito ? PRIVATELY : { credentials: 'include' };
            return expectOk(await fetch(url, { signal, ...access }));
          });
          if (!format) throw new Error(`Not an image: ${content.type}`);
          return addFile(content, format.extension, format.mime);
        } catch (error) {
          throw new ClipError('imageFailed', error);
        }
      }),
    fetchPrivately: (url, extension) =>
      busy(async () => {
        try {
          const content = await loadFile(async (signal) =>
            expectOk(await fetch(url, { signal, ...PRIVATELY })),
          );
          return addFile(content, extension, content.type);
        } catch (error) {
          throw new ClipError('saveFailed', error);
        }
      }),
    encodeScreenshot: (dataUrl, format, quality) =>
      busy(async () => addPicture(await encodeDataUrl(dataUrl, format, quality))),
    async beginStitch(size) {
      const id = crypto.randomUUID();
      stitches.set(id, createStitch(size));
      expire(id);
      return id;
    },
    addTile: (id, dataUrl, y) => using(id, stitch, (held) => held.add(dataUrl, y)),
    finishStitch: (id, format, quality) =>
      using(id, stitch, async (held) => {
        const ready = addPicture(await held.encode(format, quality));
        discard(id);
        return ready;
      }),
    release: async (id) => discard(id),
    isIdle: async () => !pages.size && !stitches.size && !files.size && !running,
  };
}

function expectOk(response: Response): Response {
  if (!response.ok) throw new Error(`Status ${response.status}`);
  return response;
}

function unknownContent(id: string): never {
  throw new Error(`The workspace holds nothing with the ID ${id}`);
}
