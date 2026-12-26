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

import { BEGINNING_LENGTH, imageFormat } from './image-format';

// How long to wait for more data of one image, and for more of any image of a page.
const NEXT_DATA = 30_000;
const NEXT_DATA_OF_ANY = 60_000;
// Nothing takes longer than this, whatever a server does to keep it going.
const LATEST = 5 * 60_000;
// Of one image in a page, in bytes. A larger one would hardly leave a file that opens.
const MAX_EMBEDDED = 100_000_000;

/** Aborts when nothing was received for a while, or at the latest after `LATEST`. */
export interface TimeLimit {
  signal: AbortSignal;
  received(): void;
  /** Has to be called in the end. What is still being loaded ends as well. */
  end(): void;
}

function timeLimit(nextData: number): TimeLimit {
  const controller = new AbortController();
  const giveUp = () => controller.abort(new DOMException('Too slow', 'TimeoutError'));
  const latest = setTimeout(giveUp, LATEST);
  let next = setTimeout(giveUp, nextData);
  return {
    signal: controller.signal,
    received() {
      clearTimeout(next);
      next = setTimeout(giveUp, nextData);
    },
    end() {
      clearTimeout(latest);
      clearTimeout(next);
      controller.abort();
    },
  };
}

/** For all images of a page together. It starts right away. */
export const limitForPage = () => timeLimit(NEXT_DATA_OF_ANY);

/**
 * Loads an image, as long as data keeps coming. `request` has to use the signal. Fails for
 * what is no image, without waiting for its end. `format` is missing if it is one that is
 * not known here. With `page`, the image is to be embedded there, and must not be too large.
 */
export function loadImage(
  request: (signal: AbortSignal) => Promise<Response>,
  page?: TimeLimit,
): Promise<{ content: Blob; format: Awaited<ReturnType<typeof imageFormat>> }> {
  const look = async (content: Blob) => {
    const format = await imageFormat(content);
    if (!format && !content.type.startsWith('image/'))
      throw new Error(`Not an image: ${content.type}`);
    return { content, format };
  };
  return load(request, look, page);
}

/** Loads any other file in the same way. Fails for a web page, such as one for logging in. */
export function loadFile(request: (signal: AbortSignal) => Promise<Response>): Promise<Blob> {
  return load(request, async (content) => {
    if (/html/.test(content.type)) throw new Error(`Not a file: ${content.type}`);
    return content;
  });
}

/** `look` gets the beginning, and in the end all of it. It throws if that is not wanted. */
async function load<T>(
  request: (signal: AbortSignal) => Promise<Response>,
  look: (content: Blob) => Promise<T>,
  page?: TimeLimit,
): Promise<T> {
  page?.signal.throwIfAborted();
  const own = timeLimit(NEXT_DATA);
  try {
    const signal = page ? AbortSignal.any([page.signal, own.signal]) : own.signal;
    const response = await request(signal);
    const type = typeOf(response);
    const pieces: Uint8Array<ArrayBuffer>[] = [];

    let size = 0;
    const reader = response.body?.getReader();
    for (let read = await reader?.read(); read?.value; read = await reader!.read()) {
      if (!read.value.length) continue;
      own.received();
      page?.received();
      pieces.push(read.value);
      const before = size;
      size += read.value.length;
      if (page && size > MAX_EMBEDDED) throw new Error('Too large to embed');
      // Some never end, such as the pictures of a camera.
      if (before < BEGINNING_LENGTH && size >= BEGINNING_LENGTH)
        await look(new Blob(pieces, { type }));
    }
    if (!size) throw new Error('The answer is empty');
    return await look(new Blob(pieces, { type }));
  } finally {
    own.end();
  }
}

/**
 * Without parameters. Empty if there is none, or nothing that could be one. If the server
 * sent several, the last one counts, as in browsers.
 */
function typeOf(response: Response): string {
  const types = (response.headers.get('Content-Type') ?? '')
    .split(',')
    .map((type) => /^\s*([\w.+-]+\/[\w.+-]+)\s*(;|$)/.exec(type)?.[1])
    .filter((type) => type !== undefined);
  return types.at(-1)?.toLowerCase() ?? '';
}
