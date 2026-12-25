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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ClipError } from '../src/shared/types';
import { createWorkspace } from '../src/workspace/workspace';

const PNG = 'data:image/png;base64,UE5H';
const JPEG = 'data:image/jpeg;base64,SlBFRw==';

/** What this browser can encode. Safari gives a PNG if asked for WebP. */
let encodable: string[];
let canvases: FakeCanvas[];
let picture: { width: number; height: number };
/** The canvases that work here. A larger one stays empty, or fails when it is used. */
let holds: (width: number, height: number) => boolean;
let failure: Error | undefined;

// jsdom has no canvas. The browser tests check real pictures.
class FakeCanvas {
  drawn: unknown[][] = [];
  asked: { type: string; quality?: number }[] = [];
  readonly size: [number, number];
  private pixel = '';
  constructor(
    public width: number,
    public height: number,
  ) {
    this.size = [width, height];
    canvases.push(this);
  }
  getContext() {
    const works = holds(this.width, this.height);
    const use = () => {
      if (!works && failure) throw failure;
      return works;
    };
    return {
      drawImage: (_picture: unknown, ...where: number[]) => this.drawn.push(where),
      fillRect: (...place: number[]) => void (use() && (this.pixel = place.join())),
      clearRect: () => (this.pixel = ''),
      getImageData: (...place: number[]) => ({
        data: [0, 0, 0, use() && this.pixel === place.join() ? 255 : 0],
      }),
    };
  }
  async convertToBlob(options: { type: string; quality?: number }) {
    this.asked.push(options);
    if (!encodable.length) throw new DOMException('Encoding failed', 'EncodingError');
    const type = encodable.includes(options.type) ? options.type : 'image/png';
    return new Blob([type], { type });
  }
}

const start = () => createWorkspace({ fetch: vi.fn(), now: () => new Date() });
const codeOf = (work: Promise<unknown>) =>
  work.then(
    () => 'done',
    (error: ClipError) => error.code,
  );
const contentOf = async (workspace: ReturnType<typeof start>, id: string) => {
  const { base64, mime } = await workspace.getFile(id);
  return { mime, text: atob(base64) };
};

beforeEach(() => {
  encodable = ['image/png', 'image/jpeg', 'image/webp'];
  canvases = [];
  picture = { width: 1000, height: 500 };
  holds = () => true;
  failure = undefined;
  vi.stubGlobal('OffscreenCanvas', FakeCanvas);
  vi.stubGlobal('createImageBitmap', async () => ({ ...picture, close() {} }));
  URL.createObjectURL = () => 'blob:test';
  URL.revokeObjectURL = () => {};
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('a picture of the visible area', () => {
  it.each([
    ['png', PNG, 'png', 'PNG'],
    ['jpeg', JPEG, 'jpg', 'JPEG'],
  ] as const)('stays as the browser made it (%s)', async (format, dataUrl, extension, text) => {
    const workspace = start();
    const file = await workspace.encodeScreenshot(dataUrl, format, 50);
    expect(file.extension).toBe(extension);
    expect(await contentOf(workspace, file.id)).toEqual({ mime: `image/${format}`, text });
    expect(canvases).toEqual([]);
  });

  it('is made into WebP, in the quality of the settings', async () => {
    const workspace = start();
    const file = await workspace.encodeScreenshot(PNG, 'webp', 85);
    expect(file.extension).toBe('webp');
    expect((await contentOf(workspace, file.id)).mime).toBe('image/webp');
    expect(canvases[0]!.size).toEqual([1000, 500]);
    expect(canvases[0]!.asked).toEqual([{ type: 'image/webp', quality: 0.85 }]);
  });

  it.each([
    [['image/png', 'image/jpeg'], 'jpg', 'image/jpeg'],
    [['image/png'], 'png', 'image/png'],
  ])('is another kind if the browser only makes %s', async (kinds, extension, mime) => {
    encodable = kinds;
    const workspace = start();
    const file = await workspace.encodeScreenshot(PNG, 'webp', 90);
    expect(file.extension).toBe(extension);
    expect((await contentOf(workspace, file.id)).mime).toBe(mime);
  });

  it('is too large if nothing works', async () => {
    encodable = [];
    const workspace = start();
    expect(await codeOf(workspace.encodeScreenshot(PNG, 'webp', 90))).toBe('tooLarge');
    expect(canvases[0]!.asked.map(({ type }) => type)).toEqual([
      'image/webp',
      'image/jpeg',
      'image/png',
    ]);
    expect(await workspace.isIdle()).toBe(true);
  });
});

describe('a picture of the whole page', () => {
  /** Joins pictures taken at these places, and tells what was drawn where. */
  async function stitch(height: number, places: number[], dpr = 1) {
    const workspace = start();
    const id = await workspace.beginStitch({ width: 1000 / dpr, height, dpr });
    for (const y of places) await workspace.addTile(id, PNG, y);
    const file = await workspace.finishStitch(id, 'png', 90);
    return { workspace, id, file, drawn: canvases[0]!.drawn };
  }

  it('has each part in its place', async () => {
    const { drawn, file } = await stitch(1500, [0, 500, 1000]);
    expect(drawn).toEqual([
      [0, 0, 1000, 500, 0, 0, 1000, 500],
      [0, 0, 1000, 500, 0, 500, 1000, 500],
      [0, 0, 1000, 500, 0, 1000, 1000, 500],
    ]);
    expect(canvases.map(({ size }) => size)).toEqual([[1000, 1500]]);
    expect(file.extension).toBe('png');
  });

  it('is as sharp as the screen', async () => {
    const { drawn } = await stitch(500, [0, 250], 2);
    expect(canvases[0]!.size).toEqual([1000, 1000]);
    expect(drawn[1]).toEqual([0, 0, 1000, 500, 0, 500, 1000, 500]);
  });

  it('keeps what an earlier part shows, except where that may have a scroll bar', async () => {
    // Fixed elements are only in the first part. The second one must not cut them.
    const { drawn } = await stitch(530, [0, 30]);
    expect(drawn[1]).toEqual([0, 450, 1000, 50, 0, 480, 1000, 50]);
  });

  it('ends where the last part ends', async () => {
    await stitch(5000, [0, 500]);
    expect(canvases[1]!.size).toEqual([1000, 1000]);
    expect(canvases[1]!.asked).toHaveLength(1);
    expect(canvases[0]!.asked).toEqual([]);
  });

  // Chrome 145 does not fail here. It cuts the picture off.
  it.each([
    ['webp', 16_383, 'webp'],
    ['webp', 16_384, 'jpg'],
    ['jpeg', 65_500, 'jpg'],
    ['webp', 65_501, 'png'],
  ] as const)('is not made into %s with a height of %i if that cannot be', async (format, height, extension) => {
    picture.height = height;
    const workspace = start();
    const id = await workspace.beginStitch({ width: 1000, height, dpr: 1 });
    await workspace.addTile(id, PNG, 0);
    expect((await workspace.finishStitch(id, format, 90)).extension).toBe(extension);
  });

  it.each([
    [1280, 65_535, 1, 'chrome', 'done'],
    [1280, 65_536, 1, 'chrome', 'tooLarge'],
    [1280, 32_768, 2, 'chrome', 'tooLarge'],
    [16_384, 16_384, 1, 'chrome', 'done'],
    [16_385, 16_384, 1, 'chrome', 'tooLarge'],
    [1280, 65_535, 1, 'firefox', 'done'],
    [1280, 65_536, 1, 'firefox', 'tooLarge'],
    [16_385, 16_384, 1, 'firefox', 'tooLarge'],
    [1280, Infinity, 1, 'chrome', 'tooLarge'],
  ])('of %d x %d, enlarged %d times, in %s: %s', async (width, height, dpr, name, expected) => {
    vi.stubEnv('BROWSER', name);
    const workspace = start();
    expect(await codeOf(workspace.beginStitch({ width, height, dpr }))).toBe(expected);
    expect(await workspace.isIdle()).toBe(expected !== 'done');
    expect(canvases).toHaveLength(expected === 'done' ? 1 : 0);
  });

  it.each([
    ['stays empty', undefined],
    ['fails', new DOMException('Canvas exceeds max size', 'InvalidStateError')],
  ])('is too large from the start if a canvas of that size %s', async (_what, error) => {
    failure = error;
    // As in an older Firefox, or with less memory
    holds = (width, height) => height <= 32_767 && width * height <= 30_000_000;
    const workspace = start();
    const begin = (width: number, height: number) =>
      codeOf(workspace.beginStitch({ width, height, dpr: 1 }));
    expect(await begin(900, 32_768)).toBe('tooLarge');
    expect(await begin(1001, 30_000)).toBe('tooLarge');
    expect(canvases.map(({ width, height }) => [width, height])).toEqual([[0, 0], [0, 0]]);
    expect(await workspace.isIdle()).toBe(true);
    expect(await begin(900, 32_767)).toBe('done');
    expect(await begin(1000, 30_000)).toBe('done');
  });

  it('is held until it is finished or released', async () => {
    const workspace = start();
    const id = await workspace.beginStitch({ width: 1000, height: 500, dpr: 1 });
    expect(await workspace.isIdle()).toBe(false);
    await workspace.release(id);
    expect(await workspace.isIdle()).toBe(true);
    // Its memory is free at once.
    expect([canvases[0]!.width, canvases[0]!.height]).toEqual([0, 0]);
    await expect(workspace.addTile(id, PNG, 0)).rejects.toThrow(id);

    const done = await stitch(500, [0]);
    expect(await done.workspace.isIdle()).toBe(false);
    await done.workspace.release(done.file.id);
    expect(await done.workspace.isIdle()).toBe(true);
  });

  it('is given up 5 minutes after the last part', async () => {
    vi.useFakeTimers();
    const workspace = start();
    const id = await workspace.beginStitch({ width: 1000, height: 1000, dpr: 1 });
    await vi.advanceTimersByTimeAsync(299_000);
    await workspace.addTile(id, PNG, 0);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(await workspace.isIdle()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await workspace.isIdle()).toBe(true);
    expect(canvases[0]!.width).toBe(0);

    // Never while it is encoded, however long that takes
    const slow = await workspace.beginStitch({ width: 1000, height: 500, dpr: 1 });
    await workspace.addTile(slow, PNG, 0);
    const canvas = canvases.at(-1)!;
    const encode = canvas.convertToBlob.bind(canvas);
    canvas.convertToBlob = async (options) => {
      await new Promise((resolve) => setTimeout(resolve, 400_000));
      expect(canvas.width).toBe(1000);
      return encode(options);
    };
    const finished = workspace.finishStitch(slow, 'png', 90);
    await vi.advanceTimersByTimeAsync(400_000);
    expect((await finished).extension).toBe('png');
    // Nothing goes on for one that is finished or released.
    expect(vi.getTimerCount()).toBe(0);
    await workspace.release(await workspace.beginStitch({ width: 1000, height: 500, dpr: 1 }));
    expect(vi.getTimerCount()).toBe(0);
  });

  it('is given up as well if no part came at all', async () => {
    vi.useFakeTimers();
    const workspace = start();
    await workspace.beginStitch({ width: 1000, height: 500, dpr: 1 });
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('is given up as well if it could not be finished', async () => {
    vi.useFakeTimers();
    encodable = [];
    const workspace = start();
    const id = await workspace.beginStitch({ width: 1000, height: 500, dpr: 1 });
    await workspace.addTile(id, PNG, 0);
    expect(await codeOf(workspace.finishStitch(id, 'png', 90))).toBe('tooLarge');
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('is too large if it cannot be encoded, and then still has to be released', async () => {
    encodable = [];
    const workspace = start();
    const id = await workspace.beginStitch({ width: 1000, height: 500, dpr: 1 });
    await workspace.addTile(id, PNG, 0);
    expect(await codeOf(workspace.finishStitch(id, 'png', 90))).toBe('tooLarge');
    await workspace.release(id);
    expect(await workspace.isIdle()).toBe(true);
  });
});
