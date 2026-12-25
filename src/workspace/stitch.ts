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

import { fromBase64 } from '../shared/base64';
import type { Settings } from '../shared/settings';
import { ClipError } from '../shared/types';

type Format = Settings['screenshotFormat'];

/** An encoded picture, with the extension that fits its content. */
export interface Encoded {
  blob: Blob;
  extension: string;
  mime: string;
}

// Chrome 145 reports no error for a picture with a longer side. It cuts it off.
const FORMATS: Record<Format, { mime: string; extension: string; maxSide: number }> = {
  webp: { mime: 'image/webp', extension: 'webp', maxSide: 16_383 },
  jpeg: { mime: 'image/jpeg', extension: 'jpg', maxSide: 65_500 },
  png: { mime: 'image/png', extension: 'png', maxSide: Infinity },
};

// The largest canvas. Beyond it, Chrome's stays empty. An older Firefox may stop earlier.
const MAX_AREA = 2 ** 28;
const MAX_SIDE = 65_535;

// The last rows of a screen can show a sideways scroll bar.
const SCROLL_BAR = 20;

/** The picture of a whole page, joined from pictures of its parts. */
export interface Stitch {
  /** The pictures come from top to bottom. `y` is the place on the page. */
  add(dataUrl: string, y: number): Promise<void>;
  encode(format: Format, quality: number): Promise<Encoded>;
  /** Frees the memory, which can be 1 GB, without waiting for the browser to do it. */
  discard(): void;
}

/** Rejects a page that would not fit with `tooLarge`. The size is in CSS pixels. */
export function createStitch(size: { width: number; height: number; dpr: number }): Stitch {
  const { dpr } = size;
  const width = Math.round(size.width * dpr);
  const height = Math.round(size.height * dpr);
  const tooLarge = () => new ClipError('tooLarge', new Error(`${width} x ${height} pixels`));
  if (!(Math.max(width, height) <= MAX_SIDE && width * height <= MAX_AREA)) throw tooLarge();
  const { canvas, context } = createCanvas(width, height);
  const discard = () => {
    canvas.width = canvas.height = 0;
  };
  if (!keepsDrawing(context, width, height)) {
    discard();
    throw tooLarge();
  }
  /** Where the last picture ends, and up to where nothing is drawn over it. */
  let end = 0;
  let kept = 0;

  return {
    async add(dataUrl, y) {
      const picture = await createImageBitmap(toBlob(dataUrl));
      const top = Math.round(y * dpr);
      // The first screen has the fixed elements. The next one must not cut them.
      const skip = Math.max(0, kept - top);
      const rows = picture.height - skip;
      if (rows > 0)
        context.drawImage(picture, 0, skip, picture.width, rows, 0, top + skip, picture.width, rows);
      end = Math.max(end, top + picture.height);
      kept = end - Math.ceil(SCROLL_BAR * dpr);
      picture.close();
    },
    async encode(format, quality) {
      if (end >= height) return encodeCanvas(canvas, format, quality);
      // The page has become shorter.
      const shorter = createCanvas(width, end);
      shorter.context.drawImage(canvas, 0, 0);
      return encodeCanvas(shorter.canvas, format, quality);
    },
    discard,
  };
}

/** Encodes a picture in that format, unless it already is. */
export async function encodeDataUrl(
  dataUrl: string,
  format: Format,
  quality: number,
): Promise<Encoded> {
  const { mime, extension } = FORMATS[format];
  if (dataUrl.startsWith(`data:${mime};`)) return { blob: toBlob(dataUrl), mime, extension };
  const picture = await createImageBitmap(toBlob(dataUrl));
  const { canvas, context } = createCanvas(picture.width, picture.height);
  context.drawImage(picture, 0, 0);
  picture.close();
  return encodeCanvas(canvas, format, quality);
}

/** In the format asked for, or else as JPEG or PNG. `quality` is from 10 to 100. */
async function encodeCanvas(
  canvas: OffscreenCanvas,
  format: Format,
  quality: number,
): Promise<Encoded> {
  for (const candidate of new Set<Format>([format, 'jpeg', 'png'])) {
    const { mime, extension, maxSide } = FORMATS[candidate];
    if (Math.max(canvas.width, canvas.height) > maxSide) continue;
    try {
      const blob = await canvas.convertToBlob({ type: mime, quality: quality / 100 });
      // A browser that does not know the format makes a PNG.
      if (blob.type === mime) return { blob, mime, extension };
    } catch (error) {
      console.warn(`The screenshot could not be encoded as ${mime}`, error);
    }
  }
  throw new ClipError('tooLarge', new Error(`${canvas.width} x ${canvas.height} pixels`));
}

function createCanvas(width: number, height: number) {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d');
  if (!context) throw new ClipError('tooLarge', new Error('No canvas'));
  return { canvas, context };
}

/** Whether the last pixel can be drawn and read back, so that the browser has all of the canvas. */
function keepsDrawing(
  context: OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
): boolean {
  const pixel = [width - 1, height - 1, 1, 1] as const;
  try {
    context.fillRect(...pixel);
    const alpha = context.getImageData(...pixel).data[3];
    context.clearRect(...pixel);
    return alpha === 255;
  } catch {
    return false;
  }
}

function toBlob(dataUrl: string): Blob {
  const [, mime, base64] = /^data:([^;]+);base64,(.*)$/s.exec(dataUrl) ?? [];
  if (base64 === undefined) throw new Error('Not a picture');
  return new Blob([fromBase64(base64)], { type: mime });
}
