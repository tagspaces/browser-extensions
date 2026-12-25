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
import { ClipError, type CapturedPage } from '../shared/types';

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
  /** Frees a page or a file, and the file's address. Unknown IDs are ignored. */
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

export function createWorkspace(deps: { fetch: typeof fetch; now(): Date }): Workspace {
  const { fetch, now } = deps;
  const pages = new Map<string, CapturedPage>();
  const files = new Map<string, { ready: ReadyFile; blob: Blob }>();
  let running = 0;

  const page = (id: string) => pages.get(id) ?? unknownContent(id);
  const file = (id: string) => files.get(id) ?? unknownContent(id);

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
        const dataUrl = await toDataUrl(blob);
        const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        return { base64, mime: blob.type, extension: ready.extension };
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
    async release(id) {
      pages.delete(id);
      const held = files.get(id);
      if (!held) return;
      URL.revokeObjectURL(held.ready.url);
      files.delete(id);
    },
    isIdle: async () => !pages.size && !files.size && !running,
  };
}

function unknownContent(id: string): never {
  throw new Error(`The workspace holds nothing with the ID ${id}`);
}

function fromBase64(base64: string): Uint8Array<ArrayBuffer> {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function toDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}
