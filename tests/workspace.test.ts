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
import { createWorkspace, type ConvertOptions, type Workspace } from '../src/workspace/workspace';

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
const image = (type = 'image/png', status = 200, content: string | Uint8Array = PNG_BYTES) =>
  new Response(Buffer.from(content), { status, headers: type ? { 'Content-Type': type } : {} });
const start = (fetch: Fetch = async () => image()) => {
  const fetchSpy = vi.fn(fetch);
  return { fetch: fetchSpy, workspace: createWorkspace({ fetch: fetchSpy, now: () => NOW }) };
};
const urls = (fetch: ReturnType<typeof start>['fetch']) => fetch.mock.calls.map(([url]) => url);
/**
 * A server that sends a piece of an image every few seconds, and then the end, or nothing
 * more at all. Without any pieces, it does not even answer.
 */
const sending = (pieces: number, seconds: number, ends = true): Fetch => async (_url, init) => {
  const signal = init!.signal!;
  const later = () => new Promise((resolve) => setTimeout(resolve, seconds * 1000));
  if (!pieces) await new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
  let sent = 0;
  const body = new ReadableStream<Uint8Array>(
    {
      start: (stream) => signal.addEventListener('abort', () => stream.error(signal.reason)),
      async pull(stream) {
        if (sent === pieces && ends) return stream.close();
        await (sent < pieces ? later() : new Promise(() => {}));
        if (!signal.aborted) stream.enqueue(sent++ ? Uint8Array.of(0) : PNG_START);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, { headers: { 'Content-Type': 'image/png' } });
};
const DEAD = sending(0, 0);
/** A server that sends an image of this many MB, and counts them. */
const large = (megabytes: number) => {
  const sent = { megabytes: 0, aborted: false };
  const piece = new Uint8Array(1_000_000);
  piece.set(PNG_START);
  const fetch: Fetch = async (_url, init) => {
    init!.signal!.addEventListener('abort', () => (sent.aborted = true));
    const body = new ReadableStream<Uint8Array>(
      {
        pull(stream) {
          if (sent.megabytes === megabytes) return stream.close();
          sent.megabytes++;
          stream.enqueue(piece);
        },
      },
      { highWaterMark: 0 },
    );
    return new Response(body, { headers: { 'Content-Type': 'image/png' } });
  };
  return { sent, fetch };
};
/** Reading a blob takes real time, though little. */
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(0);
  }
};
const pass = async (seconds: number) => {
  for (let i = 0; i < seconds; i++) {
    await vi.advanceTimersByTimeAsync(1000);
    await settle();
  }
};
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

  it('fails if the page gets too long for a text, for which Chrome gives an empty one', async () => {
    const { workspace } = start();
    const id = await workspace.putPage(page('<p>Long</p>'));
    vi.spyOn(Element.prototype, 'outerHTML', 'get').mockReturnValue('');
    const converting = workspace.convert(id, options());
    await expect(converting).rejects.toMatchObject({ code: 'tooLarge' });
    expect(blobs.size).toBe(0);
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

  describe('has limits for the images of a page', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
    afterEach(() => void vi.useRealTimers());

    /** Converts a page with images from these servers. */
    async function convert(servers: Fetch[]) {
      const signals: AbortSignal[] = [];
      const { workspace, fetch } = start(async (url, init) => {
        signals.push(init!.signal!);
        return servers[Number(String(url).split('/').at(-1))]!(url, init);
      });
      const images = servers.map((_, i) => `<img src="${i}">`).join('');
      const id = await workspace.putPage(page(`${images}<p>The end</p>`));
      let html: string | undefined;
      void workspace.convert(id, options()).then(async ({ url }) => (html = await text(url)));
      return {
        fetch,
        signals,
        /** Lets time pass, and returns the numbers of the images in the file if it is there. */
        after: async (seconds: number) => {
          await pass(seconds);
          if (html === undefined) return undefined;
          expect(html).toContain('<p>The end</p>');
          const doc = new DOMParser().parseFromString(html, 'text/html');
          return [...doc.images].flatMap(({ src }, i) => {
            if (src.startsWith('data:image/png')) return [i];
            expect(src).toBe(`https://e.com/a/${i}`);
            return [];
          });
        },
      };
    }
    const good: Fetch = async () => image();
    const dead = (count: number) => Array<Fetch>(count).fill(DEAD);

    it('but takes one that comes slowly', async () => {
      const { after } = await convert([sending(5, 20)]);
      expect(await after(99)).toBeUndefined();
      expect(await after(2)).toEqual([0]);
      expect(vi.getTimerCount()).toBe(1); // that of the page
    });

    it.each<[string, Fetch, number]>([
      ['never answers', DEAD, 30],
      ['answers, but sends nothing', sending(1, 1000), 30],
      ['stops in the middle', sending(2, 20, false), 70],
    ])('and gives one up 30 seconds after its last data (%s)', async (_what, server, end) => {
      const { after, signals } = await convert([server]);
      expect(await after(end - 1)).toBeUndefined();
      expect(signals[0]!.aborted).toBe(false);
      expect(await after(1)).toEqual([]);
      expect(signals[0]!.aborted).toBe(true);
    });

    it('and gives all up a minute after the last data, asking for nothing more', async () => {
      const { after, fetch, signals } = await convert([good, ...dead(99)]);
      expect(await after(59)).toBeUndefined();
      expect(await after(1)).toEqual([0]);
      const asked = fetch.mock.calls.length;
      expect(asked).toBeLessThanOrEqual(13);
      expect(signals.every(({ aborted }) => aborted)).toBe(true);
      await after(60);
      expect(fetch).toHaveBeenCalledTimes(asked);
    });

    it('where data for any of them counts for all', async () => {
      const { after } = await convert([sending(5, 20), ...dead(99)]);
      expect(await after(159)).toBeUndefined();
      expect(await after(1)).toEqual([0]);
    });

    it('and waits 5 minutes at the latest', async () => {
      const { after, signals } = await convert([sending(1000, 20), good]);
      expect(await after(299)).toBeUndefined();
      expect(await after(1)).toEqual([1]);
      expect(signals[0]!.aborted).toBe(true);
    });

    it('which dead ones do not use up for good ones', async () => {
      const { after } = await convert([...dead(10), good, good]);
      expect(await after(61)).toEqual([10, 11]);
    });

    it('which are new for every page', async () => {
      const { workspace } = start(async (url, init) => (String(url).endsWith('good') ? good : DEAD)(url, init));
      for (const src of ['dead', 'good']) {
        const id = await workspace.putPage(page(`<img src="${src}">`));
        const file = workspace.convert(id, options());
        await pass(src === 'dead' ? 61 : 1);
        expect((await text((await file).url)).includes('src="data:')).toBe(src === 'good');
      }
    });
  });

  it('embeds no image of more than 100 MB, and does not load the rest of one', async () => {
    const huge = large(150);
    const { workspace } = start(async (url, init) =>
      String(url).endsWith('huge') ? huge.fetch(url, init) : image(),
    );
    const id = await workspace.putPage(page('<img src="huge"><img src="a.png">'));
    const html = await text((await workspace.convert(id, options())).url);
    expect(html).toContain('src="https://e.com/a/huge"');
    expect(html).toContain('src="data:image/png;base64,');
    expect(huge.sent).toEqual({ megabytes: 101, aborted: true });
  });

  it('embeds nothing for an empty answer', async () => {
    const { workspace } = start(async () => image('image/png', 200, ''));
    const id = await workspace.putPage(page('<img src="a.png">'));
    expect(await text((await workspace.convert(id, options())).url)).toContain('src="https://e.com/a/a.png"');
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
      // What the browser calls this would make Chrome change the extension.
      await workspace.putFile({ base64: '', mime: 'message/rfc822', extension: 'mhtml' }),
      await workspace.putFile({ base64: '', mime: 'image/webp', extension: 'webp' }),
    ];
    expect(made.map((file) => [file.extension, blobs.get(file.url)!.type])).toEqual([
      ['html', 'text/html'],
      ['md', 'text/markdown'],
      ['mhtml', 'application/octet-stream'],
      ['webp', 'image/webp'],
    ]);
  });

  it('returns a file as it was put in', async () => {
    const { workspace } = start();
    const file = { base64: PNG_BASE64, mime: 'image/png', extension: 'png' };
    const ready = await workspace.putFile(file);
    expect(ready).toMatchObject({ extension: 'png', size: PNG_BYTES.length });
    expect(await workspace.getFile(ready.id)).toEqual({ ...file, count: 1 });
    expect(await workspace.claimFile(ready.id)).toEqual(ready);
    const empty = await workspace.putFile({ ...file, base64: '' });
    expect(await workspace.getFile(empty.id)).toEqual({ ...file, base64: '', count: 1 });
  });

  it('returns a large file in parts', async () => {
    const { workspace } = start();
    const PART = 4_500_000;
    const bytes = Uint8Array.from({ length: 2 * PART + 5 }, (_, index) => index % 251);
    const { id } = await workspace.putFile({ base64: Buffer.from(bytes).toString('base64'), mime: 'image/png', extension: 'png' });
    const parts = await Promise.all([0, 1, 2].map((part) => workspace.getFile(id, part)));
    expect(parts.map(({ count }) => count)).toEqual([3, 3, 3]);
    const contents = parts.map(({ base64 }) => Buffer.from(base64, 'base64'));
    expect(contents.map(({ length }) => length)).toEqual([PART, PART, 5]);
    expect(Buffer.concat(contents).equals(bytes)).toBe(true);
  });

  it('makes one file of several, which are gone then', async () => {
    const { workspace } = start();
    const put = (content: string) =>
      workspace.putFile({ base64: btoa(content), mime: '', extension: 'mhtml', expires: true });
    const parts = [await put('One, '), await put('two'), await put('!')];
    const joined = await workspace.joinFiles(parts.map(({ id }) => id), { mime: 'image/png', extension: 'png' });
    expect(await text(joined.url)).toBe('One, two!');
    expect(blobs.get(joined.url)!.type).toBe('image/png');
    expect(joined).toMatchObject({ extension: 'png', size: 9 });
    expect([...blobs.keys()]).toEqual([joined.url]);
    await expect(workspace.joinFiles([joined.id, 'gone'], { mime: '', extension: 'png' })).rejects.toThrow('gone');
    expect(await text(joined.url)).toBe('One, two!');
    await workspace.release(joined.id);
    expect(await workspace.isIdle()).toBe(true);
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

  it.each<[string, string, string | Uint8Array]>([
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
    // A web page can start as an SVG does.
    const types = extension === 'svg' ? ['application/xml'] : ['text/html', 'application/xhtml+xml'];
    for (const type of ['', 'application/octet-stream', 'text/plain', 'image/tiff', ...types]) {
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

  it.each(['text/html', 'Text/HTML; charset=utf-8', 'application/xhtml+xml', 'text/html, text/html; charset=utf-8'])(
    'does not take a web page (%s) that starts with a drawing for an image',
    async (type) => {
      for (const content of ['<svg></svg><p>Log in</p>', '<!-- x --><svg></svg><p>Log in</p>']) {
        const { workspace } = start(async () => image(type, 200, content));
        await expect(workspace.fetchImage('https://e.com/i', OPEN)).rejects.toThrow('imageFailed');
      }
    },
  );

  // Some servers send the header twice, which arrives as one with a comma.
  it.each([
    ['image/jxl, image/jxl', 'jxl'],
    ['image/jxl; q="a,b", image/jxl; q="a,b"', 'jxl'],
    ['text/plain, image/jxl', 'jxl'],
    ['image/jxl, ', 'jxl'],
    ['image/jxl, */*', 'jxl'],
  ])('understands the type "%s"', async (type, extension) => {
    const { workspace } = start(async () => image(type, 200, 'not known here'));
    expect((await workspace.fetchImage('https://e.com/i', OPEN)).extension).toBe(extension);
  });

  it('saves an image of any size', async () => {
    const { workspace } = start(large(101).fetch);
    expect((await workspace.fetchImage('https://e.com/photo.png', OPEN)).size).toBe(101_000_000);
  });

  it('does not wait for the end of what is no image', async () => {
    const cancelled = vi.fn();
    const { workspace } = start(async (_url, init) => {
      init!.signal!.addEventListener('abort', cancelled);
      // As a camera does, for ever. It never closes.
      const body = new ReadableStream({
        async pull(stream) {
          await new Promise((resolve) => setTimeout(resolve, 1));
          stream.enqueue(Buffer.from('--part\r\n'.repeat(100)));
        },
      });
      return new Response(body, { headers: { 'Content-Type': 'multipart/x-mixed-replace' } });
    });
    await expect(workspace.fetchImage('https://e.com/camera', OPEN)).rejects.toThrow('imageFailed');
    expect(cancelled).toHaveBeenCalled();
  });

  describe('has limits', () => {
    beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
    afterEach(() => void vi.useRealTimers());

    it.each<[string, Fetch, number]>([
      ['30 seconds without an answer', DEAD, 30],
      ['30 seconds after the last data', sending(2, 20, false), 70],
      ['5 minutes in all', sending(1000, 20), 300],
    ])('of %s', async (_what, server, end) => {
      const { workspace, fetch } = start(server);
      let error: unknown;
      workspace.fetchImage('https://e.com/i.png', OPEN).catch((reason: unknown) => (error = reason));
      await pass(end - 1);
      expect(error).toBeUndefined();
      await pass(1);
      expect(error).toMatchObject({ code: 'imageFailed' });
      expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
      expect(await workspace.isIdle()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('but not for one that comes slowly', async () => {
      const { workspace } = start(sending(5, 20));
      const file = workspace.fetchImage('https://e.com/i.png', OPEN);
      await pass(101);
      expect((await file).size).toBe(PNG_START.length + 4);
    });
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
    ['nothing at all, sent as an image', async () => image('image/png', 200, '')],
  ])('rejects %s', async (_name, fetch) => {
    const { workspace } = start(fetch);
    const error = await workspace.fetchImage('https://e.com/i.png', OPEN).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ClipError);
    expect((error as ClipError).code).toBe('imageFailed');
    expect(await workspace.isIdle()).toBe(true);
  });
});

describe('fetchPrivately', () => {
  const url = 'https://e.com/a.pdf';

  it('loads any file without the login and the cache of the normal windows', async () => {
    const { workspace, fetch } = start(async () => image('application/pdf; x=y', 200, '%PDF'));
    const file = await workspace.fetchPrivately(url, 'pdf');
    expect(file).toMatchObject({ extension: 'pdf', size: 4 });
    expect(blobs.get(file.url)!.type).toBe('application/pdf');
    expect(await text(file.url)).toBe('%PDF');
    expect(fetch.mock.calls).toEqual([
      [url, { credentials: 'omit', cache: 'no-store', signal: expect.any(AbortSignal) }],
    ]);
  });

  it.each<[string, Fetch]>([
    ['status 403', async () => image('application/pdf', 403, '%PDF')],
    ['a web page in its place, as for logging in', async () => image('text/html; charset=utf-8', 200, 'Log in')],
    ['no connection', async () => Promise.reject(new TypeError('Failed to fetch'))],
    ['nothing at all', async () => image('application/pdf', 200, '')],
  ])('rejects %s', async (_name, fetch) => {
    const { workspace } = start(fetch);
    await expect(workspace.fetchPrivately(url, 'pdf')).rejects.toMatchObject({ code: 'saveFailed' });
    expect(await workspace.isIdle()).toBe(true);
  });

  it.each<[string, Fetch, number]>([
    ['30 seconds after the last data', sending(2, 20, false), 70],
    ['5 minutes in all', sending(1000, 20), 300],
  ])('has the limits of an image: %s', async (_what, server, end) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { workspace } = start(server);
      let error: unknown;
      workspace.fetchPrivately(url, 'pdf').catch((reason: unknown) => (error = reason));
      await pass(end - 1);
      expect(error).toBeUndefined();
      await pass(1);
      expect(error).toMatchObject({ code: 'saveFailed' });
    } finally {
      vi.useRealTimers();
    }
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
    await expect(workspace.claimFile(file.id)).rejects.toThrow();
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
    expect(await workspace.claimFile(file.id)).toEqual(file);
  });
});

describe('a file that waits for a window', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const FILE = { base64: 'QUI=', mime: 'image/png', extension: 'png' };

  it.each([
    ['put in like that', (workspace: Workspace) => workspace.putFile({ ...FILE, expires: true })],
    [
      'joined like that',
      async (workspace: Workspace) => {
        const { id } = await workspace.putFile(FILE);
        return workspace.joinFiles([id], { mime: 'image/png', extension: 'png', expires: true });
      },
    ],
    [
      'made before',
      async (workspace: Workspace) => {
        const file = await workspace.putFile(FILE);
        await vi.advanceTimersByTimeAsync(400_000);
        await workspace.letExpire(file.id);
        return file;
      },
    ],
  ])('is gone with its address after 5 minutes (%s)', async (_how, put) => {
    const { workspace } = start();
    const file = await put(workspace);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(blobs.has(file.url)).toBe(true);
    expect(await workspace.isIdle()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(blobs.has(file.url)).toBe(false);
    expect(await workspace.isIdle()).toBe(true);
    await expect(workspace.claimFile(file.id)).rejects.toThrow(file.id);
  });

  it('stays longer after keep', async () => {
    const { workspace } = start();
    const file = await workspace.putFile({ ...FILE, expires: true });
    await vi.advanceTimersByTimeAsync(299_000);
    await workspace.keep(file.id);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(await workspace.isIdle()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('stays longer after it was read', async () => {
    const { workspace } = start();
    const file = await workspace.putFile({ ...FILE, expires: true });
    await vi.advanceTimersByTimeAsync(299_000);
    const reading = workspace.getFile(file.id);
    await vi.advanceTimersByTimeAsync(299_000);
    expect(await reading).toEqual({ ...FILE, count: 1 });
    expect(await workspace.isIdle()).toBe(false);
    await vi.advanceTimersByTimeAsync(300_000);
    expect(await workspace.isIdle()).toBe(true);
  });

  it('stays once it is claimed, as a Save As window can be open for long', async () => {
    const { workspace } = start();
    const file = await workspace.putFile({ ...FILE, expires: true });
    expect(await workspace.claimFile(file.id)).toEqual(file);
    await vi.advanceTimersByTimeAsync(400_000);
    expect(blobs.has(file.url)).toBe(true);
    // Which the job does from time to time
    await workspace.keep(file.id);
    await vi.advanceTimersByTimeAsync(400_000);
    expect(blobs.has(file.url)).toBe(true);
    await workspace.release(file.id);
    await workspace.letExpire(file.id);
    expect(vi.getTimerCount()).toBe(0);
    expect(await workspace.isIdle()).toBe(true);
  });
});
