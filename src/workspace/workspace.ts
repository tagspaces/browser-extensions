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


import { inspectPage, toHtml, toMarkdown } from '@tagspaces/clip-core';
import type { ClipOptions, ContentChoice, PageInspection } from '@tagspaces/clip-core';
import { fromBase64, toBase64, toDataUrl } from '../shared/base64';
import type { Settings } from '../shared/settings';
import { ClipError, type CapturedPage } from '../shared/types';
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
  browserName: string;
}

/**
 * Holds captured pages and finished files in memory, and converts them. Every
 * argument and result is plain JSON, as calls may come from another page.
 */
export interface Workspace {
  putPage(page: CapturedPage): Promise<string>;
  getPage(id: string): Promise<CapturedPage>;
  inspect(id: string): Promise<PageInspection>;
  convert(id: string, options: ConvertOptions): Promise<ReadyFile>;
  putFile(file: { base64: string; mime: string; extension: string }): Promise<ReadyFile>;
  getFile(id: string): Promise<{ base64: string; mime: string; extension: string }>;
  describeFile(id: string): Promise<ReadyFile>;
  fetchImage(url: string): Promise<ReadyFile>;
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
  url: 'application/octet-stream',
  mhtml: 'application/octet-stream',
};

// What browsers can show. The type comes from the web, so it is never used as it is.
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/apng': 'png',
  'image/avif': 'avif',
  'image/bmp': 'bmp',
  'image/gif': 'gif',
  'image/heic': 'heic',
  'image/heif': 'heif',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/jxl': 'jxl',
  'image/pjpeg': 'jpg',
  'image/png': 'png',
  'image/svg+xml': 'svg',
  'image/tiff': 'tif',
  'image/vnd.microsoft.icon': 'ico',
  'image/webp': 'webp',
  'image/x-icon': 'ico',
  'image/x-ms-bmp': 'bmp',
  'image/x-png': 'png',
};

// For one image, from the request to the end of its content.
const IMAGE_TIMEOUT = 30_000;
// The background may have been stopped in the middle of a capture. Between two parts
// it can only wait for a page that does not answer, which takes half a minute.
const STITCH_TIMEOUT = 5 * 60_000;

export function createWorkspace(deps: { fetch: typeof fetch; now(): Date }): Workspace {
  const { fetch, now } = deps;
  const pages = new Map<string, CapturedPage>();
  const files = new Map<string, { ready: ReadyFile; blob: Blob }>();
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

  function addFile(content: BlobPart, extension: string, mime: string): ReadyFile {
    const blob = new Blob([content], { type: TYPES[extension] ?? mime });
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

  function discardStitch(id: string): void {
    clearTimeout(expiries.get(id));
    expiries.delete(id);
    stitches.get(id)?.discard();
    stitches.delete(id);
  }

  /** Gives the stitch up if nothing is done with it for a while. */
  function expireStitch(id: string): void {
    clearTimeout(expiries.get(id));
    // It may have been released meanwhile.
    if (stitches.has(id)) expiries.set(id, setTimeout(() => discardStitch(id), STITCH_TIMEOUT));
  }

  /** Works on a stitch, which does not expire meanwhile. */
  const withStitch = <T>(id: string, work: (held: Stitch) => Promise<T>) =>
    busy(async () => {
      const held = stitch(id);
      clearTimeout(expiries.get(id));
      try {
        return await work(held);
      } finally {
        expireStitch(id);
      }
    });

  // As the old extension did. Chrome sends cookies where the extension has site access.
  const embeddableImage = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(IMAGE_TIMEOUT) });
    return toDataUrl(await response.blob());
  };

  return {
    async putPage(captured) {
      const id = crypto.randomUUID();
      pages.set(id, captured);
      return id;
    },
    getPage: async (id) => page(id),
    inspect: async (id) => inspectPage(page(id)),
    convert: (id, options) =>
      busy(async () => {
        const source = page(id);
        const clip: ClipOptions = {
          fetchImage: embeddableImage,
          content: options.content,
          embedImages: options.embedImages,
          fitImages: true,
          frontMatter: options.frontMatter,
          tags: options.tags,
          createdWith: `TagSpaces Web Clipper (${options.browserName})`,
          clippedAt: now().toISOString(),
          screenshot: options.screenshot,
        };
        return options.as === 'markdown'
          ? addFile(await toMarkdown(source, clip), 'md', '')
          : addFile(await toHtml(source, clip), 'html', '');
      }),
    putFile: async ({ base64, mime, extension }) => addFile(fromBase64(base64), extension, mime),
    getFile: (id) =>
      busy(async () => {
        const { ready, blob } = file(id);
        return { base64: await toBase64(blob), mime: blob.type, extension: ready.extension };
      }),
    describeFile: async (id) => file(id).ready,
    fetchImage: (url) =>
      busy(async () => {
        try {
          // Always with cookies: the image may only be visible after a login.
          const response = await fetch(url, {
            credentials: 'include',
            signal: AbortSignal.timeout(IMAGE_TIMEOUT),
          });
          if (!response.ok) throw new Error(`Status ${response.status}`);
          const content = await response.blob();
          const mime = content.type.split(';')[0]!.trim().toLowerCase();
          const extension = IMAGE_EXTENSIONS[mime];
          if (!extension) throw new Error(`Not an image: ${mime}`);
          return addFile(content, extension, mime);
        } catch (error) {
          throw new ClipError('imageFailed', error);
        }
      }),
    encodeScreenshot: (dataUrl, format, quality) =>
      busy(async () => addPicture(await encodeDataUrl(dataUrl, format, quality))),
    async beginStitch(size) {
      const id = crypto.randomUUID();
      stitches.set(id, createStitch(size));
      expireStitch(id);
      return id;
    },
    addTile: (id, dataUrl, y) => withStitch(id, (held) => held.add(dataUrl, y)),
    finishStitch: (id, format, quality) =>
      withStitch(id, async (held) => {
        const ready = addPicture(await held.encode(format, quality));
        discardStitch(id);
        return ready;
      }),
    async release(id) {
      pages.delete(id);
      discardStitch(id);
      const held = files.get(id);
      if (!held) return;
      URL.revokeObjectURL(held.ready.url);
      files.delete(id);
    },
    isIdle: async () => !pages.size && !stitches.size && !files.size && !running,
  };
}

function unknownContent(id: string): never {
  throw new Error(`The workspace holds nothing with the ID ${id}`);
}
