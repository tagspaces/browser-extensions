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
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import type { ClipError } from '../src/shared/types';
import type { ReadyFile } from '../src/workspace/workspace';
import { createDownloadsWriter } from '../src/writer/downloads';

const FILE: ReadyFile = { id: 'file-1', url: 'blob:x/1', extension: 'html', size: 3 };
const PLAIN = { subfolder: '', ask: false, incognito: false };

interface Item {
  id: number;
  url: string;
  state: 'in_progress' | 'complete' | 'interrupted';
  error?: string;
}

/** The browser's downloads. They go on when the background is stopped. */
function fakeDownloads() {
  const items = new Map<number, Item>();
  let listeners: ((delta: object) => void)[] = [];
  const download = vi.fn(async (options: { url: string }) => {
    const id = items.size + 1;
    items.set(id, { id, url: options.url, state: 'in_progress' });
    return id;
  });
  const end = (id: number, state: Item['state'], error?: string) => {
    Object.assign(items.get(id)!, { state, error });
    const change = { id, state: { current: state }, ...(error && { error: { current: error } }) };
    for (const listener of listeners) listener(change);
  };
  Object.assign(fakeBrowser, {
    downloads: {
      download,
      search: async ({ id }: { id: number }) => (items.has(id) ? [items.get(id)] : []),
      onChanged: { addListener: (listener: (delta: object) => void) => listeners.push(listener) },
    },
  });
  return { download, end, stopBackground: () => (listeners = []) };
}

function start() {
  const parts = {
    release: vi.fn<(id: string) => Promise<void>>(async () => {}),
    closeWorkspaceIfIdle: vi.fn(async () => {}),
  };
  return { ...parts, writer: createDownloadsWriter(parts) };
}

const original = fakeBrowser.downloads;
let downloads: ReturnType<typeof fakeDownloads>;
beforeEach(() => {
  fakeBrowser.reset();
  downloads = fakeDownloads();
});
afterEach(() => {
  Object.assign(fakeBrowser, { downloads: original });
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const started = () => vi.waitFor(() => expect(downloads.download).toHaveBeenCalled());
const nothingRecorded = async () => expect(await browser.storage.session.get()).toEqual({});

describe('writeFile', () => {
  it('leaves everything to the browser by default', async () => {
    const { writer } = start();
    const saving = writer.writeFile(FILE, 'Name.html', PLAIN);
    await started();
    downloads.end(1, 'complete');
    expect(await saving).toBe('saved');
    // toStrictEqual: Firefox and Chrome treat a missing option differently from false.
    expect(downloads.download.mock.calls).toStrictEqual([[{ url: 'blob:x/1', filename: 'Name.html' }]]);
  });

  it('uses the subfolder and asks', async () => {
    const { writer } = start();
    void writer.writeFile(FILE, 'Name.html', { ...PLAIN, subfolder: 'Clips', ask: true });
    await started();
    expect(downloads.download.mock.calls).toStrictEqual([
      [{ url: 'blob:x/1', filename: 'Clips/Name.html', saveAs: true }],
    ]);
  });

  it.each([
    ['firefox', { incognito: true }],
    ['chrome', {}], // which rejects the option
  ])('saves from a private window in %s', async (name, extra) => {
    vi.stubEnv('BROWSER', name);
    const { writer } = start();
    void writer.writeFile(FILE, 'Name.html', { ...PLAIN, incognito: true });
    await started();
    expect(downloads.download.mock.calls).toStrictEqual([
      [{ url: 'blob:x/1', filename: 'Name.html', ...extra }],
    ]);
  });

  it('keeps the content until the download has ended', async () => {
    const { writer, release } = start();
    const saving = writer.writeFile(FILE, 'Name.html', PLAIN);
    await started();
    expect(await browser.storage.session.get()).toEqual({ 'blob:x/1': 'file-1' });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(release).not.toHaveBeenCalled();
    downloads.end(1, 'complete');
    await saving;
    expect(release.mock.calls).toEqual([['file-1']]);
    await nothingRecorded();
  });

  it('notices a download that ends before its ID is known', async () => {
    const { writer, release } = start();
    downloads.download.mockImplementationOnce(async (options) => {
      const id = await downloads.download(options);
      downloads.end(id, 'complete');
      await new Promise((resolve) => setTimeout(resolve, 5));
      return id;
    });
    expect(await writer.writeFile(FILE, 'Name.html', PLAIN)).toBe('saved');
    expect(release.mock.calls).toEqual([['file-1']]);
  });

  it.each(['Download canceled by the user', 'CANCELLED'])(
    'takes the rejection %j for the user cancelling',
    async (message) => {
      const { writer, release } = start();
      downloads.download.mockRejectedValueOnce(new Error(message));
      expect(await writer.writeFile(FILE, 'Name.html', PLAIN)).toBe('cancelled');
      expect(release.mock.calls).toEqual([['file-1']]);
      await nothingRecorded();
    },
  );

  it('notices that the user cancels later', async () => {
    const { writer, release } = start();
    const saving = writer.writeFile(FILE, 'Name.html', PLAIN);
    await started();
    downloads.end(1, 'interrupted', 'USER_CANCELED');
    expect(await saving).toBe('cancelled');
    expect(release.mock.calls).toEqual([['file-1']]);
  });

  it('fails if the download does', async () => {
    const { writer, release } = start();
    const saving = writer.writeFile(FILE, 'Name.html', PLAIN);
    await started();
    downloads.end(1, 'interrupted', 'FILE_NO_SPACE');
    await expect(saving).rejects.toMatchObject({ name: 'ClipError', code: 'noSpace' });
    expect(release.mock.calls).toEqual([['file-1']]);
    await nothingRecorded();
  });

  it('fails without a download function, as in Safari', async () => {
    Object.assign(fakeBrowser, { downloads: undefined });
    const { writer, release } = start();
    const saving = writer.writeFile(FILE, 'Name.html', PLAIN);
    // The browser has said nothing.
    await expect(saving).rejects.toMatchObject({ code: 'saveFailed', detail: undefined });
    expect(release.mock.calls).toEqual([['file-1']]);
  });

  it('keeps two downloads apart', async () => {
    const { writer, release } = start();
    const first = writer.writeFile(FILE, 'One.html', PLAIN);
    await started();
    const second = writer.writeFile({ ...FILE, id: 'file-2', url: 'blob:x/2' }, 'Two.html', PLAIN);
    await vi.waitFor(() => expect(downloads.download).toHaveBeenCalledTimes(2));
    downloads.end(2, 'complete');
    expect(await second).toBe('saved');
    expect(release.mock.calls).toEqual([['file-2']]);
    downloads.end(1, 'interrupted', 'USER_CANCELED');
    expect(await first).toBe('cancelled');
  });
});

describe('a failure', () => {
  const FOLDER = { ...PLAIN, subfolder: 'Clips' };
  /** What the writer says if the browser refuses the download, or stops it later. */
  async function failWith(when: 'at once' | 'later', message: string, options = PLAIN) {
    const { writer } = start();
    if (when === 'at once') downloads.download.mockRejectedValueOnce(new Error(message));
    const saving = writer.writeFile(FILE, 'Name.html', options).catch((error: unknown) => error);
    if (when === 'later') {
      await started();
      downloads.end(1, 'interrupted', message);
    }
    const { code, detail, cause } = (await saving) as ClipError;
    expect(cause).toMatchObject({ message });
    return { code, detail };
  }

  describe.each(['at once', 'later'] as const)('reported %s', (when) => {
    it.each([
      ['FILE_ACCESS_DENIED', PLAIN, 'saveFailed'],
      ['FILE_FAILED', PLAIN, 'saveFailed'],
      ['FILE_FAILED', FOLDER, 'subfolderFailed'],
      ['FILE_ACCESS_DENIED', FOLDER, 'subfolderFailed'],
      ['FILE_NO_SPACE', PLAIN, 'noSpace'],
      ['FILE_NO_SPACE', FOLDER, 'noSpace'],
      ['NETWORK_FAILED', FOLDER, 'saveFailed'],
      ['FILE_NAME_TOO_LONG', FOLDER, 'saveFailed'],
    ])('has the reason of the browser: %s, %j', async (message, options, code) => {
      expect(await failWith(when, message, options)).toEqual({ code, detail: message });
    });
  });

  // All that Firefox says if it can't make the folder
  it.each([
    [PLAIN, 'saveFailed'],
    [FOLDER, 'subfolderFailed'],
  ])('that Firefox does not explain may come from the folder: %j', async (options, code) => {
    const detail = 'An unexpected error occurred';
    expect(await failWith('at once', detail, options)).toEqual({ code, detail });
  });

  it('is not taken for cancelling because of the address in it', async () => {
    const { writer } = start();
    const problem = 'Access denied for URL file:///a/How to cancel.pdf';
    downloads.download.mockRejectedValueOnce(new Error(problem));
    const saving = writer.writeUrl('file:///a/How%20to%20cancel.pdf', 'X.pdf', PLAIN);
    await expect(saving).rejects.toMatchObject({ detail: 'Access denied for URL …' });
  });

  it('is told of a download that takes no file of ours', async () => {
    const { writer } = start();
    downloads.download.mockRejectedValueOnce(new Error('Invalid filename'));
    await expect(writer.writeUrl('https://e.com/x.pdf', 'X.pdf', FOLDER)).rejects.toMatchObject({
      code: 'saveFailed',
      detail: 'Invalid filename',
    });
  });
});

describe('after the background was restarted while saving', () => {
  it.each(['complete', 'interrupted'] as const)('releases the content of a download that is %s', async (state) => {
    const before = start();
    void before.writer.writeFile(FILE, 'Name.html', PLAIN);
    await started();
    downloads.stopBackground();
    const { release, closeWorkspaceIfIdle } = start();
    downloads.end(1, state);
    await vi.waitFor(() => expect(closeWorkspaceIfIdle).toHaveBeenCalled());
    expect(release.mock.calls).toEqual([['file-1']]);
    expect(before.release).not.toHaveBeenCalled();
    await nothingRecorded();
  });

  it('ignores the downloads of others', async () => {
    const { release, closeWorkspaceIfIdle } = start();
    await downloads.download({ url: 'https://e.com/x.zip' });
    downloads.end(1, 'complete');
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(release).not.toHaveBeenCalled();
    expect(closeWorkspaceIfIdle).not.toHaveBeenCalled();
  });
});

describe('writeUrl', () => {
  it('is done once the download has ended', async () => {
    const { writer } = start();
    const options = { subfolder: 'A/B', ask: true, incognito: false };
    const saving = writer.writeUrl('https://e.com/x.pdf', 'X.pdf', options);
    await started();
    downloads.end(1, 'complete');
    expect(await saving).toBe('saved');
    expect(downloads.download.mock.calls).toStrictEqual([
      [{ url: 'https://e.com/x.pdf', filename: 'A/B/X.pdf', saveAs: true }],
    ]);
    await nothingRecorded();
  });

  it('fails if the download does soon, as with a file in the way of the subfolder', async () => {
    const { writer } = start();
    const options = { ...PLAIN, subfolder: 'Clips' };
    const saving = writer.writeUrl('https://e.com/x.pdf', 'X.pdf', options);
    await started();
    downloads.end(1, 'interrupted', 'FILE_FAILED');
    await expect(saving).rejects.toMatchObject({ code: 'subfolderFailed', detail: 'FILE_FAILED' });
  });

  it('does not wait longer than 5 seconds for a file from the web', async () => {
    vi.useFakeTimers();
    try {
      const { writer } = start();
      const done = vi.fn();
      void writer.writeUrl('https://e.com/film.mp4', 'Film.mp4', PLAIN).then(done);
      await vi.advanceTimersByTimeAsync(4_900);
      expect(done).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(200);
      expect(done).toHaveBeenCalledWith('saved');
      // Nobody is there any more to be told.
      downloads.end(1, 'interrupted', 'NETWORK_FAILED');
      await vi.advanceTimersByTimeAsync(10);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits for the end of a local file, which may not be there', async () => {
    const { writer } = start();
    const saving = writer.writeUrl('file:///a/b.png', 'b.png', PLAIN);
    await vi.waitFor(() => expect(downloads.download).toHaveBeenCalled());
    downloads.end(1, 'interrupted', 'FILE_FAILED');
    await expect(saving).rejects.toMatchObject({ code: 'saveFailed' });
    const next = writer.writeUrl('file:///a/c.png', 'c.png', PLAIN);
    await vi.waitFor(() => expect(downloads.download).toHaveBeenCalledTimes(2));
    downloads.end(2, 'complete');
    expect(await next).toBe('saved');
  });

  it('tells cancelling from failing', async () => {
    const { writer } = start();
    downloads.download.mockRejectedValueOnce(new Error('Download canceled by the user'));
    expect(await writer.writeUrl('https://e.com/x.pdf', 'X.pdf', PLAIN)).toBe('cancelled');
    downloads.download.mockRejectedValueOnce(new Error('Invalid filename'));
    await expect(writer.writeUrl('https://e.com/x.pdf', 'X.pdf', PLAIN)).rejects.toMatchObject({
      code: 'saveFailed',
    });
  });
});
