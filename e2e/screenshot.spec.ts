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

import type { Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import type { ClipRequest, JobResult } from '../src/shared/types';
import { expect, test } from './fixture';
import { leftBehind, savedFiles, sendJob, sourceOf } from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const DATE = /^\d{8}$/;
const RED = 'rgb(200,0,0)';
const GREEN = 'rgb(0,150,0)';
const WHITE = 'rgb(255,255,255)';

type Setting = Partial<Record<'screenshotFormat' | 'screenshotQuality', unknown>>;
const set = (worker: Worker, settings: Setting) =>
  worker.evaluate((values) => chrome.storage.sync.set(values), settings);

/** The size of a picture, and its colors down its right edge as [color, rows]. */
function look(page: Page, content: Buffer) {
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
    const picture = await createImageBitmap(new Blob([bytes]));
    const { width, height } = picture;
    const canvas = new OffscreenCanvas(1, height);
    const context = canvas.getContext('2d')!;
    context.drawImage(picture, 5 - width, 0);
    const { data } = context.getImageData(0, 0, 1, height);
    const bands: [string, number][] = [];
    for (let row = 0; row < height; row++) {
      const [red, green, blue, alpha] = data.slice(row * 4, row * 4 + 4);
      const color = alpha ? `rgb(${red},${green},${blue})` : 'nothing';
      if (bands.at(-1)?.[0] === color) bands.at(-1)![1]++;
      else bands.push([color, 1]);
    }
    return { width, height, bands };
  }, content.toString('base64'));
}

/** What fixed and sticky elements look like, to compare before and after. */
const stateOf = (page: Page) =>
  page.evaluate(() => ({
    scrollY,
    html: document.documentElement.outerHTML,
    styles: [...document.querySelectorAll('header, h2')].map((element) => {
      const { clipPath, position, top } = getComputedStyle(element);
      return { clipPath, position, top };
    }),
    animations: document.getAnimations().length,
  }));

test.describe('the visible area', () => {
  test('is what the screen shows', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('tall.html'));
    await page.evaluate(() => scrollTo({ top: 300, behavior: 'instant' }));
    const source = await sourceOf(worker, page);
    const result = await sendJob(extensionPage, { action: 'screenshot', source, tags: ['a1'] });
    const [file] = await savedFiles(worker);
    expect(result).toEqual({ ok: true, fileName: file!.name });
    const [, title, tags] = /^(.*) \[(.*)\]\.png$/.exec(file!.name)!;
    expect(title).toBe('Tall page');
    const [own, kind, host, date] = tags!.split(' ');
    expect([own, kind, host]).toEqual(['a1', 'screenshot', '127.0.0.1']);
    expect(date).toMatch(DATE);

    const { width, height, bands } = await look(extensionPage, file!.content);
    expect({ width, height }).toEqual(page.viewportSize());
    expect(bands).toEqual([
      ['rgb(40,100,200)', 100],
      ['rgb(60,100,200)', 200],
      ['rgb(80,100,200)', 200],
      ['rgb(100,100,200)', 200],
      ['rgb(120,100,200)', 20],
    ]);
  });

  const starts = { png: '\x89PNG', jpeg: '\xff\xd8\xff', webp: 'RIFF' };
  for (const [format, extension] of [['png', 'png'], ['jpeg', 'jpg'], ['webp', 'webp']] as const)
    test(`and the whole page are saved as ${format}`, async ({ context, worker, extensionPage, site }) => {
      await set(worker, { screenshotFormat: format });
      const page = await context.newPage();
      await page.goto(site.url('tall.html'));
      const source = await sourceOf(worker, page);
      for (const action of ['screenshot', 'fullScreenshot'] as const)
        expect((await sendJob(extensionPage, { action, source })).ok).toBe(true);
      const files = await savedFiles(worker);
      const heights = [];
      for (const { name, content } of files) {
        expect(name.endsWith(`].${extension}`)).toBe(true);
        expect(content.toString('latin1').startsWith(starts[format])).toBe(true);
        if (format === 'webp') expect(content.toString('latin1', 8, 12)).toBe('WEBP');
        heights.push((await look(extensionPage, content)).height);
      }
      expect(heights).toEqual([720, 2400]);
    });

  for (const format of ['jpeg', 'webp'])
    test(`has the quality of the settings as ${format}`, async ({ context, worker, extensionPage, site }) => {
      const page = await context.newPage();
      await page.goto(site.url('article.html'));
      const source = await sourceOf(worker, page);
      for (const screenshotQuality of [10, 100]) {
        await set(worker, { screenshotFormat: format, screenshotQuality });
        for (const action of ['screenshot', 'fullScreenshot'] as const)
          await sendJob(extensionPage, { action, source });
      }
      const sizes = (await savedFiles(worker)).map(({ content }) => content.length);
      expect(sizes[2]).toBeGreaterThan(sizes[0]! * 1.5);
      expect(sizes[3]).toBeGreaterThan(sizes[1]! * 1.5);
    });

  test('is embedded in each of several files saved at once', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    const actions = ['html', 'bookmark', 'html', 'bookmark'] as const;
    await Promise.all(actions.map((action) => sendJob(extensionPage, { action, source })));
    const files = await savedFiles(worker);
    expect(files).toHaveLength(4);
    for (const { content } of files)
      expect(content.toString().includes('data-screenshot="data:image/jpeg')).toBe(true);
  });
});

test.describe('the whole page', () => {
  test('has every part once and in order', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('tall.html'));
    await page.evaluate(() => scrollTo({ top: 340, behavior: 'instant' }));
    const before = await stateOf(page);
    const source = await sourceOf(worker, page);
    const result = await sendJob(extensionPage, { action: 'fullScreenshot', source });
    expect(await stateOf(page)).toEqual(before);
    const [file] = await savedFiles(worker);
    expect(result).toEqual({ ok: true, fileName: file!.name });
    expect(file!.name).toMatch(/^Tall page \[screenshot 127\.0\.0\.1 \d{8}\]\.png$/);
    // Like everything else, it asks only if the settings say so.
    expect(file!.saveAs).toBeUndefined();
    const { width, bands } = await look(extensionPage, file!.content);
    expect(width).toBe(1280);
    expect(bands).toEqual(Array.from({ length: 12 }, (_, band) => [`rgb(${(band + 1) * 20},100,200)`, 200]));
    await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
  });

  test('has fixed and sticky elements once', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('sticky.html'));
    await page.evaluate(() => scrollTo(0, 1200));
    // The page's own transitions start and end.
    await page.waitForSelector('.scrolled');
    await expect.poll(async () => (await stateOf(page)).animations).toBe(0);
    const before = await stateOf(page);
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'fullScreenshot', source });
    await expect.poll(() => stateOf(page)).toEqual(before);
    const [file] = await savedFiles(worker);
    const { bands } = await look(extensionPage, file!.content);
    expect(bands).toEqual([[RED, 60], [WHITE, 940], [GREEN, 60], [WHITE, 1000]]);
  });

  test('does not cut the fixed header if the page is hardly longer than the screen', async ({
    context,
    worker,
    extensionPage,
    site,
  }) => {
    const page = await context.newPage();
    await page.setViewportSize({ width: 1000, height: 2030 });
    await page.goto(site.url('sticky.html'));
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'fullScreenshot', source });
    const [file] = await savedFiles(worker);
    const { bands } = await look(extensionPage, file!.content);
    expect(bands).toEqual([[RED, 60], [WHITE, 940], [GREEN, 60], [WHITE, 1000]]);
  });

  const THIRDS = [['rgb(40,100,200)', 800], ['rgb(80,100,200)', 800], ['rgb(120,100,200)', 800]];

  for (const [by, last] of [['page', '?page=2'], ['route', '#/s2']] as const)
    test(`may change its own address while it is scrolled (${last})`, async ({
      context,
      worker,
      extensionPage,
      site,
    }) => {
      const page = await context.newPage();
      await page.goto(site.url(`endless.html?by=${by}`));
      const source = await sourceOf(worker, page);
      const job = sendJob(extensionPage, { action: 'fullScreenshot', source });
      await page.waitForURL((url) => url.href.endsWith(last));
      expect((await job).ok).toBe(true);
      const [file] = await savedFiles(worker);
      expect((await look(extensionPage, file!.content)).bands).toEqual(THIRDS);
    });

  test('is another one if the page adds a history entry', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('endless.html?by=entry'));
    const source = await sourceOf(worker, page);
    const result = await sendJob(extensionPage, { action: 'fullScreenshot', source });
    expect(result).toEqual({ ok: false, error: 'tabChanged' });
    expect(await savedFiles(worker)).toEqual([]);
    expect(await page.evaluate(() => scrollY)).toBe(0);
    await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
  });

  test('is another one if the user goes back in a single-page app', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('single-page.html'));
    const source = await sourceOf(worker, page);
    const job = sendJob(extensionPage, { action: 'fullScreenshot', source });
    await page.waitForFunction(() => scrollY >= 720);
    await page.evaluate(() => history.back());
    expect(await job).toEqual({ ok: false, error: 'tabChanged' });
    expect(page.url()).toBe(site.url('single-page.html'));
    expect(await savedFiles(worker)).toEqual([]);
  });

  test('is still the same if the user follows a link within it', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('single-page.html'));
    const source = await sourceOf(worker, page);
    const job = sendJob(extensionPage, { action: 'fullScreenshot', source });
    await page.waitForFunction(() => scrollY >= 720);
    await page.evaluate(() => document.querySelector('a')!.click());
    expect((await job).ok).toBe(true);
    expect(page.url()).toMatch(/#main$/);
    const [file] = await savedFiles(worker);
    expect((await look(extensionPage, file!.content)).bands).toEqual([[RED, 2400]]);
  });

  for (const [to, how, height] of [
    ['floor', 'up', 720],
    ['round', 'to the nearest line, further up', 720],
    ['round', 'to the nearest line, further down', 726],
    ['round', 'to the nearest line, also if asked for a bit less', 743],
    ['round', 'to the nearest line, one pixel further down', 749],
    ['further', 'down', 720],
  ] as const)
    test(`may correct its scroll position ${how}`, async ({ context, worker, extensionPage, site }) => {
      const page = await context.newPage();
      await page.setViewportSize({ width: 1280, height });
      await page.goto(site.url(`corrected.html?to=${to}`));
      const source = await sourceOf(worker, page);
      const result = await sendJob(extensionPage, { action: 'fullScreenshot', source });
      expect(result.ok).toBe(true);
      const [file] = await savedFiles(worker);
      expect((await look(extensionPage, file!.content)).bands).toEqual(THIRDS);
    });

  test('is given up if it moves so far down that rows would be missing', async ({
    context,
    worker,
    extensionPage,
    site,
  }) => {
    const page = await context.newPage();
    await page.goto(site.url('corrected.html?to=ceil&grid=1000'));
    const source = await sourceOf(worker, page);
    const result = await sendJob(extensionPage, { action: 'fullScreenshot', source });
    expect(result).toEqual({ ok: false, error: 'captureFailed' });
    expect(await savedFiles(worker)).toEqual([]);
  });

  test('is saved although a frame adds a history entry', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('frame-entry.html'));
    const before = await page.evaluate(() => history.length);
    const source = await sourceOf(worker, page);
    const result = await sendJob(extensionPage, { action: 'fullScreenshot', source });
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    expect(result.ok).toBe(true);
    const [file] = await savedFiles(worker);
    expect((await look(extensionPage, file!.content)).bands).toEqual(THIRDS);
  });

  test('is complete if the browser does not say what scrolls', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('no-doctype.html'));
    expect(await page.evaluate(() => document.scrollingElement)).toBeNull();
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'fullScreenshot', source });
    const [file] = await savedFiles(worker);
    const { width, bands } = await look(extensionPage, file!.content);
    expect(width).toBe(1280);
    expect(bands).toEqual(THIRDS);
  });

  test('has what sticks to the edge of a panel', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('panels.html'));
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'fullScreenshot', source });
    const [file] = await savedFiles(worker);
    const { bands } = await look(extensionPage, file!.content);
    expect(bands).toEqual([[GREEN, 60], [WHITE, 940], [RED, 1000]]);
  });

  test('is dimmed by a dialog only on its first screen', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('dialog.html'));
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'fullScreenshot', source });
    const [file] = await savedFiles(worker);
    const { bands } = await look(extensionPage, file!.content);
    expect(bands).toEqual([[RED, 720], [WHITE, 1280]]);
    expect(await page.evaluate(() => document.activeElement!.tagName)).toBe('INPUT');
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });

  for (const [key, to] of [['Home', 0], ['End', 99_999]] as const)
    test(`is complete if the user presses ${key} meanwhile`, async ({
      context,
      worker,
      extensionPage,
      site,
    }) => {
      const page = await context.newPage();
      await page.goto(site.url('tall.html'));
      const source = await sourceOf(worker, page);
      const job = sendJob(extensionPage, { action: 'fullScreenshot', source });
      await page.waitForFunction(() => scrollY >= 720);
      await page.evaluate((top) => scrollTo({ top, behavior: 'instant' }), to);
      expect((await job).ok).toBe(true);
      const [file] = await savedFiles(worker);
      const { bands } = await look(extensionPage, file!.content);
      expect(bands).toEqual(Array.from({ length: 12 }, (_, band) => [`rgb(${(band + 1) * 20},100,200)`, 200]));
    });

  test('is given up if the user goes on scrolling', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('tall.html'));
    const source = await sourceOf(worker, page);
    // Begun by the page itself. From here it could come too late, when the last screen is done.
    await page.evaluate(() => {
      const begin = () => {
        if (scrollY < 720) return;
        removeEventListener('scroll', begin);
        setInterval(() => scrollBy({ top: 9, behavior: 'instant' }), 50);
      };
      addEventListener('scroll', begin);
    });
    const result = await sendJob(extensionPage, { action: 'fullScreenshot', source });
    expect(result).toEqual({ ok: false, error: 'captureFailed' });
    expect(await savedFiles(worker)).toEqual([]);
  });

  // Chrome cuts a WebP off there, without an error.
  test('is a JPEG if it is too long for WebP', async ({ context, worker, extensionPage, site }) => {
    await set(worker, { screenshotFormat: 'webp' });
    const page = await context.newPage();
    await page.setViewportSize({ width: 300, height: 6000 });
    await page.goto(site.url('tall.html'));
    await page.evaluate(() => (document.body.style.paddingBottom = '14000px'));
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'fullScreenshot', source });
    const [file] = await savedFiles(worker);
    expect(file!.name).toMatch(/\.jpg$/);
    const { width, height, bands } = await look(extensionPage, file!.content);
    expect({ width, height }).toEqual({ width: 300, height: 16_400 });
    expect(bands.at(-1)![0]).toBe(WHITE);
  });

  test('is refused at once if it is too large', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('tall.html'));
    await page.evaluate(() => (document.body.style.height = '70000px'));
    const before = await stateOf(page);
    const source = await sourceOf(worker, page);
    const started = Date.now();
    const result = await sendJob(extensionPage, { action: 'fullScreenshot', source });
    expect(result).toEqual({ ok: false, error: 'tooLarge' });
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(await stateOf(page)).toEqual(before);
  });

  for (const [what, change, end] of [
    ['another tab is shown', (_page: Page, other: Page) => other.bringToFront(), 340],
    ['the page is loaded again', (page: Page) => page.reload(), undefined],
    ['the tab goes on', (page: Page) => page.goto(page.url().replace('tall', 'plain')), undefined],
  ] as const)
    test(`is given up if ${what}`, async ({ context, worker, extensionPage, site }) => {
      const page = await context.newPage();
      await page.goto(site.url('tall.html'));
      await page.evaluate(() => scrollTo({ top: 340, behavior: 'instant' }));
      const source = await sourceOf(worker, page);
      const job = sendJob(extensionPage, { action: 'fullScreenshot', source });
      await page.waitForFunction(() => scrollY >= 720);
      await change(page, extensionPage);
      expect(await job).toEqual({ ok: false, error: 'tabChanged' });
      if (end) expect(await page.evaluate(() => scrollY)).toBe(end);
      expect(await savedFiles(worker)).toEqual([]);
      await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
    });

  test('of one tab twice at once is captured one after the other', async ({
    context,
    worker,
    extensionPage,
    site,
  }) => {
    const page = await context.newPage();
    await page.goto(site.url('sticky.html'));
    const source = await sourceOf(worker, page);
    const requests: ClipRequest[] = (['fullScreenshot', 'fullScreenshot', 'screenshot'] as const).map(
      (action) => ({ action, source, title: action, tags: [] }),
    );
    const results: JobResult[] = await Promise.all(
      requests.map((request) => sendJob(extensionPage, request)),
    );
    expect(results.map(({ ok }) => ok)).toEqual([true, true, true]);
    for (const { name, content } of await savedFiles(worker)) {
      const { bands } = await look(extensionPage, content);
      const whole = [[RED, 60], [WHITE, 940], [GREEN, 60], [WHITE, 1000]];
      expect(bands).toEqual(name.startsWith('screenshot') ? [[RED, 60], [WHITE, 660]] : whole);
    }
  });
});

test.describe('on a sharp screen', () => {
  test.use({ scale: 2 });
  test('the whole page has all of its pixels', async ({ context, worker, extensionPage, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('sticky.html'));
    const source = await sourceOf(worker, page);
    await sendJob(extensionPage, { action: 'fullScreenshot', source });
    const [file] = await savedFiles(worker);
    const { width, bands } = await look(extensionPage, file!.content);
    expect(await page.evaluate(() => devicePixelRatio)).toBe(2);
    expect(width).toBe(2 * (await page.evaluate(() => innerWidth)));
    expect(bands).toEqual([[RED, 120], [WHITE, 1880], [GREEN, 120], [WHITE, 2000]]);
  });
});
