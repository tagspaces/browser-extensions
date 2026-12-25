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
import { recording, sourceFor } from '../packages/clip-core/tests/structure';
import { ClipError, type CapturedPage } from '../src/shared/types';
import { createWorkspace, type ConvertOptions } from '../src/workspace/workspace';

const NOW = new Date('2026-01-02T03:04:05.000Z');
const PNG_BYTES = Uint8Array.from([137, 80, 78, 71, 0, 255]);
const PNG_BASE64 = 'iVBORwD/';
const PNG_START = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);

// jsdom has no object URLs.
const blobs = new Map<string, Blob>();
beforeEach(() => {
  let count = 0;
  URL.createObjectURL = (blob) => {
    const url = `blob:test/${++count}`;
    blobs.set(url, blob as Blob);
    return url;
  };
  URL.revokeObjectURL = (url) => void blobs.delete(url);
});
afterEach(() => {
  blobs.clear();
  vi.restoreAllMocks();
});

type Fetch = (...args: Parameters<typeof globalThis.fetch>) => Promise<Response>;
const image = (type = 'image/png', status = 200, content: BlobPart = PNG_BYTES): Response =>
  Object.assign(new Response(null, { status }), {
    // jsdom can't read the blobs of Node's Response.
    blob: async () => new Blob([content], { type }),
  });
const start = (fetch: Fetch = async () => image()) => {
  const fetchSpy = vi.fn(fetch);
  return { fetch: fetchSpy, workspace: createWorkspace({ fetch: fetchSpy, now: () => NOW }) };
};
const urls = (fetch: ReturnType<typeof start>['fetch']) => fetch.mock.calls.map(([url]) => url);
/** A server that stops answering, before or after the headers. */
const hanging = (part: 'headers' | 'body'): Fetch => async (_url, init) => {
  const signal = init?.signal;
  const never = new Promise<never>((_resolve, reject) => {
    signal?.addEventListener('abort', () => reject(signal.reason));
  });
  return part === 'headers' ? never : Object.assign(new Response(null), { blob: () => never });
};
/** Lets time limits pass 1000 times as fast. */
const hurry = () =>
  vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Too slow', 'TimeoutError')), ms / 1000);
    return controller.signal;
  });
const page = (html: string, more: Partial<CapturedPage> = {}): CapturedPage => ({
  html,
  url: 'https://e.com/a/',
  title: 'Title',
  ...more,
});
const options = (more: Partial<ConvertOptions> = {}): ConvertOptions => ({
  as: 'html',
  content: 'full',
  tags: [],
  embedImages: true,
  frontMatter: false,
  createdWith: 'TagSpaces Web Clipper (Chrome)',
  incognito: false,
  ...more,
});
const OPEN = { incognito: false };
const text = (url: string) => blobs.get(url)!.text();

describe('convert', () => {
  it('converts a page', async () => {
    const { workspace } = start();
    const id = await workspace.putPage(page('<p>Grüße 猫</p><script>x()</script>'));
    const file = await workspace.convert(id, options());
    expect(file.extension).toBe('html');
    expect(file.size).toBe(blobs.get(file.url)!.size);
    const html = await text(file.url);
    expect(html).toContain('<p>Grüße 猫</p>');
    expect(html).not.toContain('<script');
  });

  it('writes HTML as the old extension did', async () => {
    const { workspace } = start(async () => image('text/plain'));
    const id = await workspace.putPage(sourceFor('article') as CapturedPage);
    const file = await workspace.convert(
      id,
      options({ content: 'auto', screenshot: 'data:image/jpeg;base64,AA==' }),
    );
    const doc = new DOMParser().parseFromString(await text(file.url), 'text/html');
    const old = new DOMParser().parseFromString(recording('article').saved('default').content, 'text/html');
    expect({ ...doc.body.dataset }).toEqual({
      createdwith: 'TagSpaces Web Clipper (Chrome)',
      sourceurl: old.body.dataset.sourceurl,
      scrappedon: NOW.toISOString(),
      screenshot: 'data:image/jpeg;base64,AA==',
    });
    expect(doc.head.innerHTML).toBe(old.head.innerHTML);
  });

  it('writes Markdown, with front matter only if asked for', async () => {
    const { workspace } = start();
    const id = await workspace.putPage(page('<h2>Heading</h2>'));
    const plain = await workspace.convert(id, options({ as: 'markdown' }));
    expect(plain.extension).toBe('md');
    expect(await text(plain.url)).toBe('## Heading');
    const more = options({ as: 'markdown', frontMatter: true, tags: ['one', '猫'] });
    const { url } = await workspace.convert(id, more);
    expect(await text(url)).toBe(
      '---\nurl: "https://e.com/a/"\ndate: "2026-01-02T03:04:05.000Z"\n' +
        'tags:\n  - "one"\n  - "猫"\n---\n\n## Heading',
    );
  });

  it('embeds images as the old extension did, and keeps the address if that fails', async () => {
    const { workspace, fetch } = start(async (url) => {
      if (String(url).endsWith('gone.png')) throw new TypeError('Failed to fetch');
      return image();
    });
    const id = await workspace.putPage(page('<img src="a.png"><img src="gone.png">'));
    const html = await text((await workspace.convert(id, options())).url);
    expect(html).toContain(`src="data:image/png;base64,${PNG_BASE64}"`);
    expect(html).toContain('src="https://e.com/a/gone.png"');
    expect(urls(fetch)).toEqual(['https://e.com/a/a.png', 'https://e.com/a/gone.png']);
    expect(fetch.mock.calls[0]![1]).not.toHaveProperty('credentials');

    fetch.mockClear();
    await workspace.convert(id, options({ embedImages: false }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each(['headers', 'body'] as const)('goes on without an image whose %s never come', async (part) => {
    const timeout = hurry();
    const { workspace } = start(hanging(part));
    const id = await workspace.putPage(page('<p>x</p><img src="a.png">'));
    const html = await text((await workspace.convert(id, options())).url);
    expect(html).toContain('<img src="https://e.com/a/a.png">');
    // All images together, and this one.
    expect(timeout.mock.calls).toEqual([[60_000], [30_000]]);
  });

  describe('has a minute for all images of a page together', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const controller = new AbortController();
        setTimeout(() => controller.abort(new DOMException('Too slow', 'TimeoutError')), ms);
        return controller.signal;
      });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** Converts a page with these images. The names say how the server answers. */
    async function convert(names: string[]) {
      const { workspace, fetch } = start(async (url, init) => {
        const seconds = /good-after-(\d+)/.exec(String(url))?.[1];
        if (seconds === undefined) return hanging('headers')(url, init);
        await new Promise((resolve) => setTimeout(resolve, Number(seconds) * 1000));
        return image();
      });
      const images = names.map((name) => `<img src="${name}">`).join('');
      const id = await workspace.putPage(page(`${images}<p>The end</p>`));
      let html: string | undefined;
      void workspace.convert(id, options()).then(async ({ url }) => (html = await text(url)));
      return {
        workspace,
        fetch,
        /** Lets time pass, and returns the file if it is there by then. */
        pass: async (seconds: number) => {
          for (let i = 0; i < seconds; i++) {
            await vi.advanceTimersByTimeAsync(1000);
            await settle();
          }
          return html;
        },
      };
    }
    /** Reading a blob takes real time, though little. */
    const settle = async () => {
      for (let i = 0; i < 10; i++) {
        await new Promise((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(0);
      }
    };
    const dead = (count: number) => Array.from({ length: count }, (_, i) => `dead-${i}`);
    const embedded = (html = '') => html.match(/src="data:image\/png/g)?.length ?? 0;

    it('then goes on without the rest, and asks for nothing more', async () => {
      const { workspace, fetch, pass } = await convert(['good-after-0', ...dead(99)]);
      expect(await pass(59)).toBeUndefined();
      const html = await pass(1);
      expect(html).toContain('<p>The end</p>');
      expect(embedded(html)).toBe(1);
      expect(html!.match(/src="https:\/\/e\.com\/a\/dead-\d+"/g)).toHaveLength(99);
      // The good one, and two rounds of ten
      expect(fetch.mock.calls.length).toBeLessThanOrEqual(21);
      // The next page has its own minute.
      const next = await workspace.putPage(page('<img src="good-after-0">'));
      const file = workspace.convert(next, options());
      await settle();
      expect(embedded(await text((await file).url))).toBe(1);
    });

    it('which also ends an image that is being loaded', async () => {
      // The last one starts after 40 seconds. Alone, it would have until 70.
      const { pass } = await convert([...Array(10).fill('good-after-20'), ...Array(10).fill('good-after-20'), 'dead-0']);
      expect(await pass(59)).toBeUndefined();
      expect(embedded(await pass(1))).toBe(20);
    });

    it('which dead images do not use up for good ones', async () => {
      const { pass } = await convert([...dead(10), 'good-after-1', 'good-after-1']);
      expect(embedded(await pass(32))).toBe(2);
    });
  });

  it.each(['', 'application/octet-stream', 'text/plain', 'text/html', 'image/webp'])('embeds an image that comes as "%s"', async (type) => {
    const { workspace } = start(async (url) =>
      String(url).endsWith('page')
        ? image(type.replace('image/webp', ''), 200, '<!DOCTYPE html><p>Log in</p>')
        : image(type, 200, PNG_START),
    );
    const id = await workspace.putPage(page('<img src="a"><img src="page">'));
    const html = await text((await workspace.convert(id, options())).url);
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).toContain('src="https://e.com/a/page"');
  });

  it('embeds an image in a format that is not known, as the page showed it', async () => {
    const { workspace } = start(async () => image('image/x-new', 200, '...'));
    const id = await workspace.putPage(page('<img src="a">'));
    expect(await text((await workspace.convert(id, options())).url)).toContain('src="data:image/x-new;base64,');
  });

  it('sends no cookies for the images of a private window, and stores nothing', async () => {
    const { workspace, fetch } = start();
    const id = await workspace.putPage(page('<img src="a.png">'));
    await workspace.convert(id, options({ incognito: true }));
    expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', cache: 'no-store' });
  });

  it('keeps two jobs apart', async () => {
    const { workspace } = start(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return image();
    });
    const save = async (word: string) => {
      const id = await workspace.putPage(page(`<p>${word}</p><img src="${word}.png">`));
      return text((await workspace.convert(id, options())).url);
    };
    const [first, second] = await Promise.all([save('apple'), save('pear')]);
    expect(first).toContain('apple');
    expect(first).not.toContain('pear');
    expect(second).toContain('pear');
    expect(second).not.toContain('apple');
  });

  it('keeps page HTML out of its own document', async () => {
    const before = document.documentElement.outerHTML;
    const { workspace } = start();
    const id = await workspace.putPage(page('<title>x</title><p id="intruder">x</p>'));
    await workspace.inspect(id);
    await workspace.convert(id, options());
    await workspace.convert(id, options({ as: 'markdown' }));
    expect(document.documentElement.outerHTML).toBe(before);
  });
});

it('inspects a page', async () => {
  const { workspace } = start();
  const id = await workspace.putPage(page('<meta name="keywords" content="one, two">'));
  expect(await workspace.inspect(id)).toMatchObject({ readable: false, title: 'Title', tags: ['one', 'two'] });
});

describe('files', () => {
  it('uses types Chrome accepts', async () => {
    const { workspace } = start();
    const id = await workspace.putPage(page('<p>x</p>'));
    const made = [
      await workspace.convert(id, options()),
      await workspace.convert(id, options({ as: 'markdown' })),
      // What the browser calls these would make Chrome change the extension.
      await workspace.putFile({ base64: '', mime: 'text/plain', extension: 'url' }),
      await workspace.putFile({ base64: '', mime: 'message/rfc822', extension: 'mhtml' }),
      await workspace.putFile({ base64: '', mime: 'image/webp', extension: 'webp' }),
    ];
    expect(made.map((file) => [file.extension, blobs.get(file.url)!.type])).toEqual([
      ['html', 'text/html'],
      ['md', 'text/markdown'],
      ['url', 'application/octet-stream'],
      ['mhtml', 'application/octet-stream'],
      ['webp', 'image/webp'],
    ]);
  });

  it('returns a file as it was put in', async () => {
    const { workspace } = start();
    const file = { base64: PNG_BASE64, mime: 'image/png', extension: 'png' };
    const ready = await workspace.putFile(file);
    expect(ready).toMatchObject({ extension: 'png', size: PNG_BYTES.length });
    expect(await workspace.getFile(ready.id)).toEqual(file);
    expect(await workspace.describeFile(ready.id)).toEqual(ready);
    const empty = await workspace.putFile({ ...file, base64: '' });
    expect(await workspace.getFile(empty.id)).toEqual({ ...file, base64: '' });
  });
});

describe('fetchImage', () => {
  it('saves an image under its real type, using the login of the site', async () => {
    const { workspace, fetch } = start(async () => image('image/webp', 200, 'RIFF....WEBPVP8 '));
    const file = await workspace.fetchImage('https://e.com/photo.png', OPEN);
    expect(file.extension).toBe('webp');
    expect(blobs.get(file.url)!.type).toBe('image/webp');
    expect((await workspace.getFile(file.id)).base64).toBe(btoa('RIFF....WEBPVP8 '));
    expect(urls(fetch)).toEqual(['https://e.com/photo.png']);
    expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: 'include' });
  });

  it('uses no login in a private window, as that would be the one of the normal window', async () => {
    const { workspace, fetch } = start();
    await workspace.fetchImage('https://e.com/photo.png', { incognito: true });
    expect(fetch.mock.calls[0]![1]).toMatchObject({ credentials: 'omit', cache: 'no-store' });
  });

  it.each([
    ['image/jpeg', 'jpg'],
    ['image/jpg', 'jpg'],
    ['image/svg+xml; charset=utf-8', 'svg'],
    ['image/vnd.microsoft.icon', 'ico'],
    ['IMAGE/PNG', 'png'],
  ])('%s becomes .%s if the content does not tell', async (type, extension) => {
    const { workspace } = start(async () => image(type, 200, '...'));
    expect((await workspace.fetchImage('https://e.com/i', OPEN)).extension).toBe(extension);
  });

  it.each<[string, string, BlobPart]>([
    ['png', 'image/png', PNG_START],
    ['jpg', 'image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0])],
    ['gif', 'image/gif', 'GIF89a...'],
    ['webp', 'image/webp', 'RIFF....WEBPVP8 '],
    ['avif', 'image/avif', '\0\0\0\x1cftypavif\0\0\0\0mif1miaf'],
    ['avif', 'image/avif', '\0\0\0\x1cftypmif1\0\0\0\0mif1avif'],
    ['bmp', 'image/bmp', 'BM\x7f\0\0\0\0\0\0\0\x36\0\0\0'],
    ['ico', 'image/x-icon', '\0\0\x01\0\x01\0'],
    ['svg', 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg"/>'],
    ['svg', 'image/svg+xml', '\ufeff<?xml version="1.0"?>\n<!-- Made by <svg> -->\n<!DOCTYPE svg PUBLIC "x" "y">\n<svg>'],
  ])('recognizes .%s, whatever the server says', async (extension, mime, content) => {
    for (const type of ['', 'application/octet-stream', 'text/plain', 'text/html', 'image/tiff']) {
      const { workspace } = start(async () => image(type, 200, content));
      const file = await workspace.fetchImage('https://e.com/i', OPEN);
      expect(file.extension).toBe(extension);
      expect(blobs.get(file.url)!.type).toBe(mime);
    }
  });

  it.each([
    ['a web page', '<!DOCTYPE html><title>Log in</title><svg></svg>'],
    ['a page that starts with a comment', '<!-- x --><html><svg>'],
    ['another film format', '\0\0\0\x1cftypisom\0\0\0\0mp41avc1'],
    ['a text', 'BMW is a car'],
    ['nothing', ''],
  ])('does not take %s for an image', async (_name, content) => {
    for (const type of ['', 'text/html; charset=utf-8']) {
      const { workspace } = start(async () => image(type, 200, content));
      await expect(workspace.fetchImage('https://e.com/i.png', OPEN)).rejects.toThrow('imageFailed');
    }
  });

  it('is quick with a file that is made to be slow', async () => {
    const { workspace } = start(async () => image('', 200, '<!---->'.repeat(1000)));
    const started = performance.now();
    await expect(workspace.fetchImage('https://e.com/i', OPEN)).rejects.toThrow('imageFailed');
    expect(performance.now() - started).toBeLessThan(500);
  });

  it.each<[string, Fetch]>([
    ['status 403', async () => image('image/png', 403)],
    ['a web page', async () => image('text/html', 200, '<!DOCTYPE html>')],
    ['a type that is no image format', async () => image('image/../exe', 200, 'MZ')],
    ['no connection', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['headers that never come', hanging('headers')],
    ['a body that never comes', hanging('body')],
  ])('rejects %s', async (_name, fetch) => {
    hurry();
    const { workspace } = start(fetch);
    const error = await workspace.fetchImage('https://e.com/i.png', OPEN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClipError);
    expect((error as ClipError).code).toBe('imageFailed');
    expect(await workspace.isIdle()).toBe(true);
  });
});

describe('release', () => {
  it('frees content', async () => {
    const { workspace } = start();
    const id = await workspace.putPage(page('<p>x</p>'));
    const file = await workspace.convert(id, options());
    await workspace.release(id);
    await expect(workspace.getPage(id)).rejects.toThrow();
    expect(await workspace.isIdle()).toBe(false);
    await workspace.release(file.id);
    await expect(workspace.getFile(file.id)).rejects.toThrow();
    await expect(workspace.describeFile(file.id)).rejects.toThrow();
    expect(blobs.has(file.url)).toBe(false);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('ignores unknown IDs', async () => {
    await expect(start().workspace.release('unknown')).resolves.toBeUndefined();
  });

  it('is not idle while something runs that holds nothing yet', async () => {
    const answer = Promise.withResolvers<Response>();
    const { workspace } = start(() => answer.promise);
    const loading = workspace.fetchImage('https://e.com/i.png', OPEN);
    expect(await workspace.isIdle()).toBe(false);
    answer.resolve(image());
    await workspace.release((await loading).id);
    expect(await workspace.isIdle()).toBe(true);
  });
});

describe('a page that nobody uses', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('is gone after 5 minutes, and the workspace is idle then', async () => {
    const { workspace } = start();
    const id = await workspace.putPage(page('<p>x</p>'));
    await vi.advanceTimersByTimeAsync(299_000);
    expect(await workspace.isIdle()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await workspace.isIdle()).toBe(true);
    await expect(workspace.getPage(id)).rejects.toThrow(id);
  });

  it.each(['getPage', 'inspect', 'keep'] as const)('stays longer after %s', async (use) => {
    const { workspace } = start();
    const id = await workspace.putPage(page('<p>x</p>'));
    await vi.advanceTimersByTimeAsync(299_000);
    await workspace[use](id);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(await workspace.isIdle()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('stays while it is converted, however long that takes', async () => {
    const answer = Promise.withResolvers<Response>();
    const { workspace } = start(() => answer.promise);
    const id = await workspace.putPage(page('<img src="i.png">'));
    const converted = workspace.convert(id, options());
    await vi.advanceTimersByTimeAsync(400_000);
    expect((await workspace.getPage(id)).html).toBe('<img src="i.png">');
    answer.resolve(image());
    // jsdom reads files with timers.
    await vi.advanceTimersByTimeAsync(1_000);
    await workspace.release((await converted).id);
    await workspace.release(id);
    expect(await workspace.isIdle()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not take files with it, nor does keeping bring anything back', async () => {
    const { workspace } = start();
    const file = await workspace.putFile({ base64: 'QUI=', mime: 'image/png', extension: 'png' });
    await vi.advanceTimersByTimeAsync(400_000);
    await workspace.keep(file.id);
    await workspace.keep('unknown');
    expect(vi.getTimerCount()).toBe(0);
    expect(await workspace.describeFile(file.id)).toEqual(file);
  });
});
