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
import { expect, test } from './fixture';
import { openPopup, savedFiles, sendJob, sourceOf } from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const DEFAULTS = {
  enableImageDataUrl: true,
  enableScreenshotEmbedding: true,
  enableFrontMatter: true,
  screenshotFormat: 'png',
  screenshotQuality: '90',
  enableAutoTagging: false,
};

// What 4.1.7 stored, all at once, with every change. Nothing here is a default.
const CHOSEN = {
  enableScreenshotEmbedding: false,
  enableFrontMatter: false,
  enableAutoTagging: true,
  enableImageDataUrl: false,
  screenshotFormat: 'webp',
  screenshotQuality: 55,
};
const STORED = {
  ...CHOSEN,
  // Without effect
  enableOpenLocationCode: false,
  enableAutomaticScreenshotTagging: false,
};

const field = (page: Page, name: string) => page.locator(`[name="${name}"]`);
const quality = (page: Page) => page.getByRole('slider', { name: 'Screenshot quality' });
const stored = (worker: Worker) => worker.evaluate(() => chrome.storage.sync.get());

async function openOptions(context: BrowserContext, worker: Worker): Promise<Page> {
  const page = await context.newPage();
  await page.goto(new URL('/options.html', worker.url()).href);
  await expect(page.getByRole('checkbox').first()).toBeVisible();
  return page;
}

/** What the page shows, by the name of the setting. */
const shown = (page: Page) =>
  page.evaluate(() =>
    Object.fromEntries(
      Array.from(document.querySelectorAll<HTMLInputElement>('[name]'), (input) => [
        input.name,
        input.type === 'checkbox' ? input.checked : input.value,
      ]),
    ),
  );

test('the button with the gear opens the settings in a tab of their own', async ({
  context,
  worker,
  site,
}) => {
  const page = await context.newPage();
  await page.goto(site.url('article.html'));
  const popup = await openPopup(context, worker, page);
  const opened = context.waitForEvent('page');
  await popup.locator('#openSettings').click();
  const options = await opened;
  await expect(options).toHaveURL(/^chrome-extension:\/\/[a-z]+\/options\.html$/);
  await expect(options).toHaveTitle(en.optionsTitle.message);
  await expect(field(options, 'enableFrontMatter')).toBeVisible();
  const kind = await options.evaluate(async () => {
    const tab = await chrome.tabs.getCurrent();
    return (await chrome.windows.get(tab!.windowId)).type;
  });
  expect(kind).toBe('normal');
});

test('has the settings of 4.1.7 in three sections, with its defaults', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  const groups = [];
  for (const group of await page.getByRole('group').all())
    groups.push([
      await group.getByRole('heading').textContent(),
      await group.locator('[name]').evaluateAll((all) => all.map((each) => each.getAttribute('name'))),
    ]);
  expect(groups).toEqual([
    ['Saving', ['enableImageDataUrl', 'enableScreenshotEmbedding', 'enableFrontMatter']],
    ['Screenshots', ['screenshotFormat', 'screenshotQuality']],
    ['Tags', ['enableAutoTagging']],
  ]);
  expect(await shown(page)).toEqual(DEFAULTS);
  // Opening the page stores nothing.
  expect(await stored(worker)).toEqual({});
});

test('every control has its text as a label', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  for (const label of [
    en.optionsImageDataUrl,
    en.optionsScreenshotEmbedding,
    en.optionsFrontMatter,
    en.optionsAutoTagging,
  ])
    await expect(page.getByRole('checkbox', { name: label.message })).toBeVisible();
  const format = page.getByRole('combobox', { name: en.optionsScreenshotFormat.message });
  await expect(format.locator('option')).toHaveText(['PNG', 'WebP', 'JPEG']);
  await expect(quality(page)).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'experimental' })).toHaveAttribute(
    'name',
    'enableAutoTagging',
  );
});

test('shows what 4.1.7 stored, and changes only what the user changes', async ({ context, worker }) => {
  await worker.evaluate((values) => chrome.storage.sync.set(values), STORED);
  const page = await openOptions(context, worker);
  expect(await shown(page)).toEqual({ ...CHOSEN, screenshotQuality: '55' });
  await expect(page.locator('output')).toHaveText('55%');
  await expect(quality(page)).toBeEnabled();

  await field(page, 'enableFrontMatter').check();
  await expect.poll(() => stored(worker)).toEqual({ ...STORED, enableFrontMatter: true });
});

test.describe('a change is stored at once and still there after a reload', () => {
  for (const name of [
    'enableImageDataUrl',
    'enableScreenshotEmbedding',
    'enableFrontMatter',
    'enableAutoTagging',
  ] as const)
    test(name, async ({ context, worker }) => {
      const page = await openOptions(context, worker);
      await field(page, name).click();
      await expect.poll(() => stored(worker)).toEqual({ [name]: !DEFAULTS[name] });
      await page.reload();
      await expect(field(page, name)).toBeChecked({ checked: !DEFAULTS[name] });
    });

  test('format and quality', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    await field(page, 'screenshotFormat').selectOption('jpeg');
    await quality(page).fill('35');
    await expect(page.locator('output')).toHaveText('35%');
    // A number, as in 4.1.7
    await expect
      .poll(() => stored(worker))
      .toEqual({ screenshotFormat: 'jpeg', screenshotQuality: 35 });
    await page.reload();
    await expect(field(page, 'screenshotFormat')).toHaveValue('jpeg');
    await expect(quality(page)).toHaveValue('35');
    await expect(page.locator('output')).toHaveText('35%');
  });
});

test('the quality is only for formats that have one', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  await expect(quality(page)).toBeDisabled();
  for (const format of ['webp', 'jpeg']) {
    await field(page, 'screenshotFormat').selectOption(format);
    await expect(quality(page)).toBeEnabled();
  }
  await field(page, 'screenshotFormat').selectOption('png');
  await expect(quality(page)).toBeDisabled();
});

test('the next save follows a change', async ({ context, worker, site }) => {
  const options = await openOptions(context, worker);
  await field(options, 'enableFrontMatter').uncheck();
  await expect.poll(() => stored(worker)).toEqual({ enableFrontMatter: false });
  const page = await context.newPage();
  await page.goto(site.url('article.html'));
  const source = await sourceOf(worker, page);
  expect(await sendJob(options, { action: 'markdown', source })).toMatchObject({ ok: true });
  const [file] = await savedFiles(worker);
  expect(file!.content.toString()).toMatch(/^# How to keep web pages/);
});

test('a change that could not be stored is taken back, with a reason', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  await page.evaluate(() => {
    const { sync } = chrome.storage;
    const set = sync.set.bind(sync);
    sync.set = (async () => {
      sync.set = set;
      throw new Error('This request exceeds the MAX_WRITE_OPERATIONS_PER_MINUTE quota.');
    }) as typeof sync.set;
  });
  const checkbox = field(page, 'enableFrontMatter');
  await checkbox.click();
  await expect(page.getByRole('alert').filter({ visible: true })).toHaveText(
    en.optionsSaveFailed.message,
  );
  await expect(checkbox).toBeChecked();
  expect(await stored(worker)).toEqual({});

  await checkbox.click();
  await expect.poll(() => stored(worker)).toEqual({ enableFrontMatter: false });
  await expect(page.getByText(en.optionsSaveFailed.message)).toHaveCount(0);
  await expect(checkbox).not.toBeChecked();
});

test('a failure does not undo a later change', async ({ context, worker }) => {
  await worker.evaluate(() => chrome.storage.sync.set({ screenshotFormat: 'jpeg' }));
  const page = await openOptions(context, worker);
  await page.evaluate(() => {
    const { sync } = chrome.storage;
    const set = sync.set.bind(sync);
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    let calls = 0;
    sync.set = (async (values: Record<string, unknown>) => {
      if (++calls === 1) {
        await wait(300);
        throw new Error('Too often');
      }
      await wait(900);
      await set(values);
    }) as typeof sync.set;
  });
  await quality(page).fill('35');
  await quality(page).fill('40');
  await expect.poll(() => stored(worker)).toMatchObject({ screenshotQuality: 40 });
  await expect(quality(page)).toHaveValue('40');
  await expect(page.getByText(en.optionsSaveFailed.message)).toHaveCount(0);
});

test('has the links and the version of 4.1.7', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  const links = await page
    .locator('footer a')
    .evaluateAll((all) => all.map((link) => [link.textContent, (link as HTMLAnchorElement).href]));
  expect(links).toEqual([
    ['License', 'https://www.tagspaces.org/legal/agplv3/'],
    ['Privacy Policy', 'https://www.tagspaces.org/legal/privacy-webclipper/'],
    ['Tutorial', 'https://docs.tagspaces.org/web-clipper/'],
    ['Changelog', 'https://github.com/tagspaces/browser-extensions/blob/master/CHANGELOG.md'],
  ]);
  await expect(page.locator('footer a:not([target="_blank"])')).toHaveCount(0);
  const { version } = await worker.evaluate(() => chrome.runtime.getManifest());
  await expect(page.locator('#extVersion')).toHaveText(`v${version}`);
});

test('works with the keyboard alone', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('name'));
  const reached = [];
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus-visible')).toHaveCSS('outline-style', 'solid');
  for (let name = await focused(); name; name = await focused()) {
    reached.push(name);
    if (name === 'enableFrontMatter') {
      await page.keyboard.press('Space');
      // Must not reload the page.
      await page.keyboard.press('Enter');
    }
    if (name === 'screenshotFormat') await page.keyboard.type('W');
    if (name === 'screenshotQuality') await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('Tab');
  }
  expect(reached).toEqual([
    'enableImageDataUrl',
    'enableScreenshotEmbedding',
    'enableFrontMatter',
    'screenshotFormat',
    'screenshotQuality',
    'enableAutoTagging',
  ]);
  await expect(page.getByRole('link', { name: 'License' })).toBeFocused();
  await expect
    .poll(() => stored(worker))
    .toEqual({ enableFrontMatter: false, screenshotFormat: 'webp', screenshotQuality: 85 });
});
