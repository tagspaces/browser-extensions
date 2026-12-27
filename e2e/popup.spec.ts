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

import type { BrowserContext, Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import en from '../_locales/en/messages.json' with { type: 'json' };
import images from './images.json' with { type: 'json' };
import { expect, test } from './fixture';
import {
  clipboardOf,
  holdEnter,
  leftBehind,
  openPopup,
  openRealPopup,
  savedFiles,
  textsOutside,
  useLongWords,
} from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const TITLE = 'How to keep web pages';
const PNG = 'data:image/png;base64,iVBOR';

const status = (popup: Page) => popup.locator('#status');
const preview = (popup: Page) => popup.frameLocator('#preview').locator('body');
const names = async (worker: Worker) => (await savedFiles(worker)).map(({ name }) => name);

/** Presses a button and waits for the name of the file. */
async function save(popup: Page, button: string): Promise<string> {
  await popup.locator(button).click();
  await expect(status(popup)).toHaveText(/^Saved ./, { timeout: 15_000 });
  return (await status(popup).locator('bdi').textContent())!;
}

const autoTag = (worker: Worker) =>
  worker.evaluate(() => chrome.storage.sync.set({ enableAutoTagging: true }));

/** Lets the next download fail with this message. */
const failOnce = (worker: Worker, problem: string) =>
  worker.evaluate((message) => {
    const download = chrome.downloads.download;
    chrome.downloads.download = (async () => {
      chrome.downloads.download = download;
      throw new Error(message);
    }) as typeof download;
  }, problem);

/**
 * Opens the article, which cannot be read before `finish`, as its last script comes late.
 * Until then its title is "Web".
 */
async function openLoading(
  context: BrowserContext,
  site: { url(path: string): string; html(name: string): Promise<string> },
) {
  const late = Promise.withResolvers<void>();
  await context.route('**/late.js', async (route) => {
    await late.promise;
    const body = `document.title = '${TITLE}'`;
    await route.fulfill({ contentType: 'text/javascript', body }).catch(() => {});
  });
  const body = (await site.html('article.html'))
    .replace(/<title>.*?<\/title>/, '<title>Web</title>')
    .replace('</body>', '<script src="/late.js"></script><p>The end</p></body>');
  await context.route('**/loading.html', (route) =>
    route.fulfill({ contentType: 'text/html', body }),
  );
  const page = await context.newPage();
  await page.goto(site.url('loading.html'), { waitUntil: 'commit' });
  return { page, finish: () => late.resolve() };
}

test.describe('the screen', () => {
  test('has the article, its title and all actions', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue(TITLE);
    await expect(popup.locator('#title')).toBeFocused();
    await expect(preview(popup)).toContainText('Pages on the web change');
    await expect(preview(popup)).not.toContainText('Imprint');
    const pressed = popup.locator('[aria-pressed=true]');
    await expect(pressed).toHaveText('simplified');

    await popup.locator('#fullPreview').click();
    await expect(pressed).toHaveText('full');
    await expect(preview(popup)).toContainText('Imprint');
    await popup.locator('#markdownPreview').click();
    await expect(pressed).toHaveText('markdown');
    await expect(preview(popup).locator('pre')).toContainText('[Imprint](https://example.com/imprint)');

    const labels = await popup.locator('#savingActionsArea button:visible').allInnerTexts();
    expect(labels.map((label) => label.trim())).toEqual([
      'Save editable page',
      'Save complete page',
      'Take Screenshot',
      'Full-Page Screenshot',
      'Create Bookmark',
    ]);
  });

  test('has a button for the settings, and one to clear the tags', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#clearTags')).toBeHidden();
    await popup.locator('#tags').fill('a1, b2');
    await popup.locator('#clearTags').click();
    await expect(popup.locator('#tags')).toHaveValue('');
    await expect(popup.locator('#tags')).toBeFocused();
    await expect(popup.locator('#clearTags')).toBeHidden();

    const opened = context.waitForEvent('page');
    await popup.locator('#openSettings').click();
    expect((await opened).url()).toContain('/options.html');
  });

  test('fits into the popup at the toolbar button, and closes', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const inPopup = await openRealPopup(context, worker, page);
    await expect
      .poll(() => inPopup(() => document.querySelector<HTMLInputElement>('#title')?.value))
      .toBe(TITLE);
    const size = await inPopup(() => {
      const { scrollWidth, scrollHeight } = document.documentElement;
      const { width } = document.getElementById('clipper')!.getBoundingClientRect();
      return { width, tooWide: scrollWidth > innerWidth, scrollHeight };
    });
    // The popup can be a bit wider: the screen is small here, and some systems have
    // scroll bars that take room.
    expect(size).toMatchObject({ width: 540, tooWide: false });
    // Chrome makes no popup higher.
    expect(size.scrollHeight).toBeLessThanOrEqual(600);
    const popups = () =>
      worker.evaluate(async () => {
        const contexts = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
        // Without the preview in it
        return contexts.filter(({ frameId }) => frameId === 0).length;
      });
    expect(await popups()).toBe(1);
    await inPopup(() => document.getElementById('closePopup')!.click());
    await expect.poll(popups).toBe(0);
  });

  test('has room for long words', async ({ context, worker, site }) => {
    await context.addInitScript(useLongWords);
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await popup.setViewportSize({ width: 540, height: 600 });
    await expect(preview(popup)).toContainText('Pages on the web');
    expect(await textsOutside(popup, 'button')).toEqual([]);
  });

  test('closes once its button has opened the settings', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    const closed = popup.waitForEvent('close');
    const opened = context.waitForEvent('page');
    await popup.locator('#openSettings').click();
    await expect((await opened).locator('#enableFrontMatter')).toBeVisible();
    await closed;
  });

  const messagesOf = async (worker: Worker) => {
    const messages = await worker.evaluateHandle(() => {
      const types: string[] = [];
      chrome.runtime.onMessage.addListener((message) => void types.push(message.type));
      return types;
    });
    return async (type: string) =>
      (await messages.jsonValue()).filter((each) => each === type).length;
  };

  test('clears the last error, and leaves nothing in the console', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const count = await messagesOf(worker);
    const popup = await openPopup(context, worker, page);
    await expect.poll(() => count('clear-error')).toBe(1);
    const problems: string[] = [];
    popup.on('console', (message) => problems.push(message.text()));
    popup.on('pageerror', (error) => problems.push(error.message));
    await popup.reload();
    await expect(popup.locator('#title')).toHaveValue(TITLE);
    await expect(preview(popup)).toContainText('Pages on the web');
    await expect.poll(() => count('clear-error')).toBe(2);
    expect(problems).toEqual([]);
  });

  test('keeps the background awake', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const count = await messagesOf(worker);
    const popup = await openPopup(context, worker, page);
    // The clock also runs a script in the preview. Chrome refuses that there, and says so
    // in the console, so only errors count here.
    await popup.clock.install();
    const errors: string[] = [];
    popup.on('pageerror', (error) => errors.push(error.message));
    await popup.reload();
    await expect(popup.locator('#title')).toHaveValue(TITLE);
    await popup.clock.runFor(60_000);
    await expect.poll(() => count('stay-awake')).toBe(3);
    expect(errors).toEqual([]);
  });
});

test.describe('each action saves its file', () => {
  for (const [button, extension, content] of [
    ['#saveWholePageAsHtml', 'html', '<h2>Choosing a format</h2>'],
    ['#saveAsMhtml', 'mhtml', 'Snapshot-Content-Location: '],
    ['#saveAsBookmark', 'html', '<h1 dir="auto"><a href="http'],
  ] as const)
    test(button, async ({ context, worker, site }) => {
      const page = await context.newPage();
      await page.goto(site.url('article.html'));
      const popup = await openPopup(context, worker, page);
      await popup.locator('#title').fill('My <b>title</b>');
      await popup.locator('#tags').fill('a1,b, 猫');
      const name = `My -b-title--b- [a1 猫].${extension}`;
      expect(await save(popup, button)).toBe(name);
      const [file, ...others] = await savedFiles(worker);
      expect(others).toEqual([]);
      expect(file!.name).toBe(name);
      expect(file!.content.toString()).toContain(content);
      await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
    });

  for (const [button, height] of [
    ['#saveScreenshot', 0],
    ['#saveFullScreenshot', 2000],
  ] as const)
    test(button, async ({ context, worker, site }) => {
      const page = await context.newPage();
      await page.goto(site.url('tall.html'));
      const popup = await openPopup(context, worker, page);
      await expect(popup.locator('#title')).toHaveValue('Tall page');
      await popup.locator('#tags').fill('a1');
      expect(await save(popup, button)).toMatch(/^Tall page \[a1 screenshot 127\.0\.0\.1 \d{8}\]\.png$/);
      const [file] = await savedFiles(worker);
      const picture = file!.content;
      expect(`data:image/png;base64,${picture.toString('base64', 0, 6)}`).toContain(PNG.slice(0, 26));
      // The height, in the header of the file
      const rows = picture.readUInt32BE(20);
      if (height) expect(rows).toBeGreaterThan(height);
      else expect(rows).toBe(await page.evaluate(() => innerHeight));
    });

  test('#downloadFile', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('images/shelf.png'));
    const popup = await openPopup(context, worker, page);
    await popup.locator('#title').fill('Shelf');
    await popup.locator('#downloadFile').click();
    await expect(status(popup)).toHaveText('Saved Shelf.png');
    await expect
      .poll(async () => (await savedFiles(worker))[0]!.content.toString('base64'))
      .toBe(images['/images/shelf.png']);
  });
});

test.describe('a selection', () => {
  const open = async (page: Page, url: string) => {
    await page.goto(url);
    await page.evaluate(() => getSelection()!.selectAllChildren(document.getElementById('pick')!));
  };

  test('is shown and saved, also as Markdown', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await open(page, site.url('selection.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#simplifiedPreview')).toHaveText('selection');
    await expect(preview(popup)).toContainText('The picked part');
    await expect(preview(popup)).not.toContainText('not selected');
    await popup.locator('#markdownPreview').click();
    expect(await save(popup, '#saveWholePageAsHtml')).toBe('Pick a part.md');
    const [file] = await savedFiles(worker);
    const markdown = file!.content.toString();
    expect(markdown).toContain('## The picked part');
    expect(markdown).toContain(`Only **this** text and [this link](${site.url('linked')})`);
    expect(markdown).not.toContain('not selected');
  });

  test('does not keep the full page from being saved', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await open(page, site.url('selection.html'));
    const popup = await openPopup(context, worker, page);
    await popup.locator('#fullPreview').click();
    await popup.locator('#markdownPreview').click();
    await expect(preview(popup)).toContainText('This paragraph is not selected.');
    await save(popup, '#saveWholePageAsHtml');
    await popup.locator('#fullPreview').click();
    await save(popup, '#saveWholePageAsHtml');
    const files = await savedFiles(worker);
    expect(files.map(({ name }) => name)).toEqual(['Pick a part.md', 'Pick a part.html']);
    for (const { content } of files)
      expect(content.toString()).toContain('This paragraph is not selected.');
  });
});

test.describe('copying what the preview shows', () => {
  /** Copies in a popup at the toolbar button, with a real click, and returns what that gives. */
  async function copyIn(mode: string, context: BrowserContext, worker: Worker, page: Page) {
    const inPopup = await openRealPopup(context, worker, page);
    const canCopy = () => inPopup(() => !!document.querySelector('#copyPreview:enabled'));
    await expect.poll(canCopy).toBe(true);
    await inPopup.click(mode);
    await expect.poll(canCopy).toBe(true);
    await inPopup.click('#copyPreview');
    const statusIn = () => inPopup(() => document.getElementById('status')!.textContent);
    await expect.poll(statusIn).toBe(en.copiedLabel.message);
    await inPopup(() => window.close()).catch(() => {});
    return clipboardOf(context, page);
  }

  test('gives Markdown as text, and nothing else', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const copied = await copyIn('#markdownPreview', context, worker, page);
    expect(Object.keys(copied)).toEqual(['text/plain']);
    expect(copied['text/plain']).toMatch(/^# How to keep web pages\n\nPages on the web change/);
    expect(copied['text/plain']).toContain('## Choosing a format');
    expect(copied['text/plain']).toContain('[Markdown](https://example.com/markdown)');
    expect(copied['text/plain']).toContain(`![A shelf of saved pages](${site.url('images/shelf.png')})`);
    expect(await savedFiles(worker)).toEqual([]);
    await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
  });

  test('gives formatted text, and a plain one as it is seen', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const copied = await copyIn('#simplifiedPreview', context, worker, page);
    const { 'text/html': html, 'text/plain': text } = copied;
    expect(html).toMatch(/<h2[^>]*>Choosing a format<\/h2>/);
    expect(html).toMatch(/<a [^>]*href="https:\/\/example\.com\/markdown"[^>]*>Markdown<\/a>/);
    expect(html).toContain(`src="${site.url('images/shelf.png')}"`);
    expect(html).not.toContain('Imprint');
    expect(html).not.toContain('inert');
    const lines = text!.split('\n').filter(Boolean);
    expect(lines.slice(0, 2)).toEqual([TITLE, expect.stringMatching(/^Pages on .* with you\.$/)]);
    expect(lines).toContain('Choosing a format');
    expect(lines).toContain('Markdown for notes');
    expect(text).toContain('while Markdown is plain text that is easy to edit');
    expect(text).not.toMatch(/[*#[\]<>]{2}|example\.com/);
  });

  test('is about the part chosen last', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const { 'text/html': html, 'text/plain': text } = await copyIn('#fullPreview', context, worker, page);
    for (const part of [html, text]) expect(part).toContain('Imprint');
  });
});

test('the text direction and language of a page are shown and saved', async ({ context, worker, site }) => {
  const page = await context.newPage();
  await page.goto(site.url('selection.html'));
  await page.evaluate(() => {
    document.documentElement.lang = 'he';
    document.body.dir = 'rtl';
    document.getElementById('pick')!.dir = 'ltr';
  });
  const languageOf = () => ({
    direction: getComputedStyle(document.body).direction,
    lang: document.documentElement.lang,
  });
  const check = async (direction: string) => {
    const popup = await openPopup(context, worker, page);
    await expect(preview(popup)).toContainText('The picked part');
    expect(await preview(popup).evaluate(languageOf)).toEqual({ direction, lang: 'he' });
    await save(popup, '#saveWholePageAsHtml');
    await popup.close();
    const saved = await context.newPage();
    await saved.setContent((await savedFiles(worker)).at(-1)!.content.toString());
    expect(await saved.evaluate(languageOf)).toEqual({ direction, lang: 'he' });
    await saved.close();
  };
  await check('rtl');
  await page.evaluate(() => getSelection()!.selectAllChildren(document.getElementById('pick')!));
  await check('ltr');
});

test.describe('a popup that closes with the press', () => {
  test('still saves what it showed', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const inPopup = await openRealPopup(context, worker, page);
    await expect
      .poll(() => inPopup(() => !!document.querySelector('#markdownPreview:enabled')))
      .toBe(true);
    await inPopup(() => {
      document.getElementById('markdownPreview')!.click();
      document.getElementById('saveWholePageAsHtml')!.click();
      window.close();
    });
    await expect.poll(() => names(worker)).toEqual([`${TITLE}.md`]);
    const [file] = await savedFiles(worker);
    expect(file!.content.toString()).toContain('## Choosing a format');
    await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
  });

  test('also before it has read the page', async ({ context, worker, site }) => {
    const { page, finish } = await openLoading(context, site);
    await autoTag(worker);
    const inPopup = await openRealPopup(context, worker, page);
    await expect.poll(() => inPopup(() => !!document.getElementById('title'))).toBe(true);
    await inPopup(() => {
      document.getElementById('saveWholePageAsHtml')!.click();
      window.close();
    });
    finish();
    await expect
      .poll(() => names(worker))
      .toEqual([`${TITLE} [clipping web-archive tagging].html`]);
    const [file] = await savedFiles(worker);
    expect(file!.content.toString()).toContain('Choosing a format');
  });

  // Sent there as text
  for (const [what, name, press] of [
    [
      'a bookmark',
      'Large.html',
      () => {
        document.getElementById('saveAsBookmark')!.click();
        window.close();
      },
    ],
    [
      'the complete page',
      'Large.mhtml',
      () => {
        document.getElementById('saveAsMhtml')!.click();
        window.close();
      },
    ],
  ] as const)
    test(`saves ${what}, however large the page is`, async ({ context, worker, site }) => {
      const body = `<title>Large</title>${`<p>${'x'.repeat(990)}</p>\n`.repeat(9000)}`;
      await context.route('**/large.html', (route) =>
        route.fulfill({ contentType: 'text/html', body }),
      );
      const page = await context.newPage();
      await page.goto(site.url('large.html'));
      const inPopup = await openRealPopup(context, worker, page);
      await expect
        .poll(() => inPopup(() => !!document.querySelector('#fullPreview:enabled')), { timeout: 20_000 })
        .toBe(true);
      await inPopup(press);
      await expect.poll(() => names(worker), { timeout: 20_000 }).toEqual([name]);
      await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
    });

  test('saves a page too large for one message once it was handed over', async ({
    context,
    worker,
    site,
  }) => {
    const text = 'x'.repeat(990);
    const body = `<title>Large</title><h1>Large</h1>${`<p>${text}</p>\n`.repeat(9000)}<p>The end</p>`;
    await context.route('**/large.html', (route) =>
      route.fulfill({ contentType: 'text/html', body }),
    );
    const page = await context.newPage();
    await page.goto(site.url('large.html'));
    const run = await worker.evaluateHandle(() => {
      const seen: { page?: boolean } = {};
      chrome.runtime.onMessage.addListener((message) => {
        if (message.type === 'run') seen.page = !!message.page;
      });
      return seen;
    });
    const inPopup = await openRealPopup(context, worker, page);
    await expect
      .poll(() => inPopup(() => document.querySelector('[aria-pressed=true]')?.id), { timeout: 20_000 })
      .toBe('simplifiedPreview');
    await inPopup(() => document.getElementById('saveWholePageAsHtml')!.click());
    await expect.poll(() => run.jsonValue(), { timeout: 20_000 }).toEqual({ page: false });
    await inPopup(() => window.close());
    await expect.poll(() => names(worker), { timeout: 20_000 }).toEqual(['Large.html']);
    const [file] = await savedFiles(worker);
    expect(file!.content.toString()).toContain('<p>The end</p>');
    await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
  });
});

test.describe('while the page is read', () => {
  const FOUND = 'clipping, web-archive, tagging';

  for (const [before, after, name] of [
    ['foo, ', `foo, bar, ${FOUND}`, 'foo bar clipping web-archive tagging'],
    ['foo,', `foo,bar, ${FOUND}`, 'foo bar clipping web-archive tagging'],
    ['foo', `foobar, ${FOUND}`, 'foobar clipping web-archive tagging'],
    ['', `${FOUND}, bar`, 'clipping web-archive tagging bar'],
  ] as const)
    test(`tags can be typed ("${before}", then "bar")`, async ({ context, worker, site }) => {
      await autoTag(worker);
      const { page, finish } = await openLoading(context, site);
      const popup = await openPopup(context, worker, page);
      await popup.locator('#tags').click();
      await popup.keyboard.type(before);
      finish();
      await expect(popup.locator('#fullPreview')).toBeEnabled();
      await popup.keyboard.type('bar');
      await expect(popup.locator('#tags')).toHaveValue(after);
      expect(await save(popup, '#saveWholePageAsHtml')).toBe(`${TITLE} [${name}].html`);
    });

  test('the title can be typed over, or changed', async ({ context, worker, site }) => {
    const { page, finish } = await openLoading(context, site);
    const popups = [];
    for (const keys of [['Tab', 'Shift+Tab'], ['Home', 'ArrowRight'], ['End']]) {
      const popup = await openPopup(context, worker, page);
      await expect(popup.locator('#title')).toHaveValue('Web');
      for (const key of keys) await popup.keyboard.press(key);
      popups.push(popup);
    }
    finish();
    const values = [];
    for (const popup of popups) {
      await expect(popup.locator('#fullPreview')).toBeEnabled();
      await popup.keyboard.type('Mine');
      values.push(await popup.locator('#title').inputValue());
    }
    expect(values).toEqual(['Mine', 'WMineeb', `${TITLE}Mine`]);
  });

  test('it can change its address, and is saved all the same', async ({ context, worker, site }) => {
    const { page, finish } = await openLoading(context, site);
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue('Web');
    await page.evaluate(() => history.replaceState(null, '', '/next/address'));
    // The browser tells the popup.
    await expect
      .poll(() => worker.evaluate(async () => (await chrome.tabs.query({})).map(({ url }) => url)))
      .toContain(page.url());
    await popup.waitForTimeout(100);
    await popup.locator('#saveWholePageAsHtml').click();
    await expect(status(popup)).toHaveText(en.savingLabel.message);
    finish();
    await expect(status(popup)).toHaveText(`${en.savedLabel.message} ${TITLE}.html`);
    const [file] = await savedFiles(worker);
    expect(file!.content.toString()).toContain(`data-sourceurl="${page.url()}"`);
  });

  test('another action can be chosen, which works at once', async ({ context, worker, site }) => {
    const { page, finish } = await openLoading(context, site);
    const popup = await openPopup(context, worker, page);
    await popup.locator('#title').fill('Mine');
    await popup.locator('#saveWholePageAsHtml').dblclick();
    await expect(status(popup)).toHaveText(en.savingLabel.message);
    await expect(popup.locator('#saveAsBookmark')).toHaveCSS('opacity', '1');
    expect(await save(popup, '#saveAsBookmark')).toBe('Mine.html');
    finish();
    await expect(popup.locator('#fullPreview')).toBeEnabled();
    // What was given up does not come after all.
    await expect.poll(() => leftBehind(worker)).toEqual({ hiddenPages: 0, session: {} });
    const [file, ...others] = await savedFiles(worker);
    expect(others).toEqual([]);
    expect(file!.content.toString()).toContain('<h1 dir="auto"><a href="http');
    expect(await save(popup, '#saveWholePageAsHtml')).toBe('Mine.html');
  });
});

test.describe('one press after another', () => {
  test('each gives its file, and a double click only one', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue(TITLE);
    await popup.locator('#saveWholePageAsHtml').dblclick();
    await expect(status(popup)).toHaveText(`Saved ${TITLE}.html`);
    await popup.locator('#title').fill('Second');
    await popup.locator('#saveWholePageAsHtml').click();
    await expect(status(popup)).toHaveText('Saved Second.html');
    await popup.locator('#saveAsMhtml').click();
    await expect(status(popup)).toHaveText('Saved Second.mhtml');
    const files = await savedFiles(worker);
    expect(files.map(({ name }) => name)).toEqual([`${TITLE}.html`, 'Second.html', 'Second.mhtml']);
    for (const { content } of files.slice(0, 2))
      expect(content.toString()).toContain('<h2>Choosing a format</h2>');
  });

  test('works after a failure, and after the user cancelled', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue(TITLE);
    await failOnce(worker, 'Disk full');
    await popup.locator('#saveWholePageAsHtml').click();
    await expect(status(popup)).toHaveText(`${en.errorSaveFailed.message} (Disk full)`);
    expect(await save(popup, '#saveWholePageAsHtml')).toBe(`${TITLE}.html`);
    await failOnce(worker, 'Download canceled by the user');
    await popup.locator('#saveAsBookmark').click();
    await expect(status(popup)).toHaveText('');
    await expect(popup.locator('#saveAsBookmark')).toHaveAttribute('aria-disabled', 'false');
    expect(await save(popup, '#saveAsBookmark')).toBe(`${TITLE}.html`);
    const files = await savedFiles(worker);
    expect(files.map(({ name }) => name)).toEqual([`${TITLE}.html`, `${TITLE}.html`]);
    // Only a bookmark has the address in its heading.
    const headings = files.map(({ content }) => content.toString().includes('<h1 dir="auto"><a href="http'));
    expect(headings).toEqual([false, true]);
  });

  test('saves the new page if the tab went on', async ({ context, worker, site }) => {
    await autoTag(worker);
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#tags')).toHaveValue('clipping, web-archive, tagging');
    await popup.locator('#tags').fill('clipping, web-archive, tagging, mine');
    await page.goto(site.url('plain.html'));
    await popup.locator('#saveAsMhtml').click();
    await expect(status(popup)).toHaveText(en.errorTabChanged.message);
    expect(await names(worker)).toEqual([]);
    await expect(popup.locator('#title')).toHaveValue('Useful links');
    await expect(popup.locator('#tags')).toHaveValue('mine');
    await expect(preview(popup)).toContainText('Three');
    expect(await save(popup, '#saveAsMhtml')).toBe('Useful links [mine].mhtml');
    expect(await save(popup, '#saveWholePageAsHtml')).toBe('Useful links [mine].html');
    const [, html] = await savedFiles(worker);
    expect(html!.content.toString()).toContain(`data-sourceurl="${page.url()}"`);
    expect(html!.content.toString()).toContain('<h1>Links</h1>');
  });
});

test.describe('a page', () => {
  test('runs nothing in the popup, and its title is text', async ({ context, worker, site }) => {
    const attack = `parent.hacked = top.hacked = true`;
    const heading = '<img src=x onerror="hacked = true"> & "quoted"';
    const body = `<!doctype html><title></title><h1>Harmless</h1>
      <script>document.title = ${JSON.stringify(heading)}</script>
      <img src="/none.png" onerror="${attack}"><svg onload="${attack}"><script>${attack}</script></svg>
      <iframe srcdoc="<script>${attack}</script>"></iframe><a href="javascript:${attack}">Script</a>
      <a href="https://example.com/">Link</a><form action="https://example.com/"><button>Send</button></form>
      <meta http-equiv="refresh" content="0; url=https://example.com/">`;
    await context.route('**/attack.html', (route) => route.fulfill({ contentType: 'text/html', body }));
    let requests = 0;
    await context.route('https://example.com/**', (route) => {
      requests++;
      return route.fulfill({ body: 'Elsewhere' });
    });
    const page = await context.newPage();
    await page.goto(site.url('attack.html'));
    await page.waitForURL('https://example.com/');
    requests = 0;
    // Without going on
    const still = body.replace(/<meta http-equiv[^>]*>/, '');
    await context.route('**/still.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: still }),
    );
    await page.goto(site.url('still.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue(heading);
    const violations = popup.locator('#previewBox img, #status img, script:not([src])');
    await expect(violations).toHaveCount(0);

    await popup.locator('#fullPreview').click();
    await expect(preview(popup)).toContainText('Harmless');
    const inside = popup.frameLocator('#preview');
    await expect(inside.locator('script, iframe, meta[http-equiv], [onerror], [onload]')).toHaveCount(0);
    // Nor does it lead anywhere.
    await inside.getByText('Link', { exact: true }).click({ force: true });
    await popup.locator('#markdownPreview').click();
    await expect(inside.locator('pre')).toContainText('Harmless');
    await expect(inside.locator('body > *')).toHaveCount(1);
    expect(await popup.locator('#preview').getAttribute('sandbox')).toBe('allow-same-origin');
    expect(await popup.evaluate(() => 'hacked' in globalThis)).toBe(false);
    expect(requests).toBe(0);

    const name = '-img src=x onerror=-hacked = true-- & -quoted-.html';
    expect(await save(popup, '#saveAsBookmark')).toBe(name);
    await expect(violations).toHaveCount(0);
  });

  test('that is protected gives the reason, and can be bookmarked', async ({ context, worker }) => {
    const page = await context.newPage();
    await page.goto('chrome://version');
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#previewMessage')).toHaveText(en.errorRestrictedPage.message);
    await expect(popup.locator('#preview')).toBeHidden();
    await expect(popup.locator('#grantAccess')).toBeHidden();
    for (const button of ['saveWholePageAsHtml', 'saveAsMhtml', 'saveFullScreenshot', 'fullPreview'])
      await expect(popup.locator(`#${button}`)).toBeDisabled();
    expect(await save(popup, '#saveAsBookmark')).toMatch(/\.html$/);
    await expect(popup.locator('#previewMessage')).toHaveText(en.errorRestrictedPage.message);
  });

  test('that came after the protected one is not saved in its place', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto('chrome://version');
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#previewMessage')).toHaveText(en.errorRestrictedPage.message);
    await page.goto(site.url('article.html'));
    await popup.locator('#saveAsBookmark').click();
    await expect(status(popup)).toHaveText(en.errorTabChanged.message);
    expect(await names(worker)).toEqual([]);
    await expect(popup.locator('#title')).toHaveValue(TITLE);
    expect(await save(popup, '#saveAsBookmark')).toBe(`${TITLE}.html`);
    const [file] = await savedFiles(worker);
    expect(file!.content.toString()).toContain(`<h1 dir="auto"><a href="${page.url()}">`);
  });

  test('with only a paragraph break selected is saved as if nothing was', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await page.evaluate(() => {
      const [first, second] = document.querySelectorAll('article p, main p, p');
      getSelection()!.setBaseAndExtent(first!, first!.childNodes.length, second!, 0);
    });
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('[aria-pressed=true]')).toHaveText('simplified');
    await expect(preview(popup)).toContainText('Pages on the web change');
    await save(popup, '#saveWholePageAsHtml');
    const [file] = await savedFiles(worker);
    expect(file!.content.toString()).toContain('Pages on the web change');
  });

  test('that is empty says so', async ({ context, worker, site }) => {
    await context.route('**/empty.html', (route) =>
      route.fulfill({ contentType: 'text/html', body: '<title>Empty</title><div></div>' }),
    );
    const page = await context.newPage();
    await page.goto(site.url('empty.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#previewMessage')).toHaveText(en.noContentExtracted.message);
    await expect(popup.locator('#title')).toHaveValue('Empty');
    await expect(popup.locator('#copyPreview')).toBeVisible();
    await expect(popup.locator('#copyPreview')).toBeDisabled();
  });

  test('that is closed leaves a reason', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(popup.locator('#title')).toHaveValue(TITLE);
    await page.close();
    await popup.locator('#saveAsMhtml').click();
    await expect(status(popup)).toHaveText(en.errorTabChanged.message);
    await expect(popup.locator('#saveAsMhtml')).toHaveAttribute('aria-disabled', 'false');
  });
});

test('the focus stays near a button that cannot be pressed any more', async ({ context, worker, site }) => {
  const page = await context.newPage();
  await page.goto(site.url('article.html'));
  const popup = await openPopup(context, worker, page);
  await expect(preview(popup)).toContainText('Pages on the web change');
  await page.goto('chrome://version');
  await popup.locator('#saveAsMhtml').press('Enter');
  // `toBeDisabled` is also true while it saves.
  await expect(popup.locator('#saveAsMhtml')).toHaveJSProperty('disabled', true);
  await expect(popup.locator('#saveScreenshot')).toBeFocused();
});

test.describe('a held Enter', () => {
  test('saves once', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(preview(popup)).toContainText('Pages on the web change');
    await popup.locator('#saveAsBookmark').focus();
    await holdEnter(popup);
    await expect(status(popup)).toHaveText(`Saved ${TITLE}.html`);
    expect(await names(worker)).toEqual([`${TITLE}.html`]);
    // The next press counts again.
    expect(await save(popup, '#saveAsBookmark')).toBe(`${TITLE}.html`);
    expect(await names(worker)).toHaveLength(2);
  });

  test('presses no other button that gets the focus meanwhile', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await expect(preview(popup)).toContainText('Pages on the web change');
    await page.goto('chrome://version');
    await popup.locator('#saveFullScreenshot').focus();
    await holdEnter(popup);
    await expect(popup.locator('#saveAsBookmark')).toBeFocused();
    expect(await names(worker)).toEqual([]);
  });
});

test('everything can be done with the keyboard', async ({ context, worker, site }) => {
  const page = await context.newPage();
  await page.goto(site.url('article.html'));
  const popup = await openPopup(context, worker, page);
  await expect(preview(popup)).toContainText('Pages on the web change');
  const focused = () => popup.evaluate(() => document.activeElement!.id);
  const { keyboard } = popup;

  // The title has the focus. Backwards, the preview is one stop, although it has links.
  await keyboard.press('Shift+Tab');
  expect(await focused()).toBe('preview');
  await keyboard.press('End');
  await expect
    .poll(() => preview(popup).evaluate((body) => body.ownerDocument.defaultView!.scrollY))
    .toBeGreaterThan(100);
  await expect(popup.locator('#copyPreview')).toBeEnabled();
  for (const id of ['openSettings', 'copyPreview', 'markdownPreview', 'fullPreview', 'simplifiedPreview']) {
    await keyboard.press('Shift+Tab');
    expect(await focused()).toBe(id);
  }
  await keyboard.press('Tab');
  await keyboard.press('Tab');
  await keyboard.press('Space');
  await expect(popup.locator('#markdownPreview')).toHaveAttribute('aria-pressed', 'true');
  await expect(preview(popup).locator('pre')).toBeVisible();

  await expect(popup.locator('#copyPreview')).toBeEnabled();
  await keyboard.press('Tab');
  await keyboard.press('Enter');
  await expect(status(popup)).toHaveText(en.copiedLabel.message);
  // For the next one, or another copy
  expect(await focused()).toBe('copyPreview');
  for (const id of ['openSettings', 'preview', 'title', 'tags']) {
    await keyboard.press('Tab');
    expect(await focused()).toBe(id);
  }
  await keyboard.type('a1');
  await keyboard.press('Tab');
  expect(await focused()).toBe('clearTags');
  await keyboard.press('Tab');
  expect(await focused()).toBe('saveWholePageAsHtml');
  await expect(popup.locator('#saveWholePageAsHtml')).toHaveCSS('outline-style', 'solid');
  await keyboard.press('Enter');
  await expect(status(popup)).toHaveText(`Saved ${TITLE} [a1].md`);
  // For the next one
  expect(await focused()).toBe('saveWholePageAsHtml');
  await keyboard.press('Tab');
  await keyboard.press('Space');
  await expect(status(popup)).toHaveText(`Saved ${TITLE} [a1].mhtml`);
});
