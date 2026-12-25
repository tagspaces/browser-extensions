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

// What 4.1.7 stored. Nothing here is a default.
const CHOSEN = {
  enableScreenshotEmbedding: false,
  enableFrontMatter: false,
  enableAutoTagging: true,
  enableImageDataUrl: false,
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
const store = (worker: Worker, values: Record<string, unknown>) =>
  worker.evaluate((all) => chrome.storage.sync.set(all), values);
const problems = (page: Page) => page.getByRole('alert').filter({ visible: true });

/** Lets the next changes take this long to be stored, or to fail. The others work as always. */
const planSets = (page: Page, plan: { wait: number; fails?: boolean }[]) =>
  page.evaluate((steps) => {
    const { sync } = chrome.storage;
    const set = sync.set.bind(sync);
    sync.set = (async (values: Record<string, unknown>) => {
      const { wait = 0, fails = false } = steps.shift() ?? {};
      await new Promise((resolve) => setTimeout(resolve, wait));
      if (fails) throw new Error('This request exceeds the MAX_WRITE_OPERATIONS_PER_MINUTE quota.');
      await set(values);
    }) as typeof sync.set;
  }, plan);

/** Runs in a page or in the background. */
function breakSettings(): void {
  // Also runs in the preview.
  if (typeof chrome === 'undefined' || !chrome.storage) return;
  chrome.storage.sync.get = (async () => {
    throw new Error('Corruption');
  }) as typeof chrome.storage.sync.get;
}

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

test('has its settings in three sections, with the defaults', async ({ context, worker }) => {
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
  await store(worker, STORED);
  const page = await openOptions(context, worker);
  expect(await shown(page)).toEqual({ ...DEFAULTS, ...CHOSEN });

  await field(page, 'enableFrontMatter').check();
  await expect.poll(() => stored(worker)).toEqual({ ...STORED, enableFrontMatter: true });
});

test('shows the format and the quality that are stored', async ({ context, worker }) => {
  await store(worker, { screenshotFormat: 'webp', screenshotQuality: 55 });
  const page = await openOptions(context, worker);
  await expect(field(page, 'screenshotFormat')).toHaveValue('webp');
  await expect(quality(page)).toHaveValue('55');
  await expect(quality(page)).toBeEnabled();
  await expect(page.locator('output')).toHaveText('55%');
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
    // As a number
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

test('the last of two quick changes counts', async ({ context, worker }) => {
  await store(worker, { screenshotFormat: 'jpeg' });
  const page = await openOptions(context, worker);
  await planSets(page, [{ wait: 500 }, { wait: 0 }]);
  await quality(page).fill('35');
  await quality(page).fill('40');
  // Both are stored by then.
  await page.waitForTimeout(1000);
  expect(await stored(worker)).toMatchObject({ screenshotQuality: 40 });
  await expect(quality(page)).toHaveValue('40');
});

test.describe('a change that could not be stored', () => {
  test('is taken back, with a reason', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 0, fails: true }]);
    const checkbox = field(page, 'enableFrontMatter');
    await checkbox.click();
    await expect(problems(page)).toHaveText(en.optionsSaveFailed.message);
    await expect(checkbox).toBeChecked();
    expect(await stored(worker)).toEqual({});

    await checkbox.click();
    await expect.poll(() => stored(worker)).toEqual({ enableFrontMatter: false });
    await expect(problems(page)).toHaveCount(0);
    await expect(checkbox).not.toBeChecked();
  });

  test('does not undo a later one', async ({ context, worker }) => {
    await store(worker, { screenshotFormat: 'jpeg' });
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 300, fails: true }, { wait: 600 }]);
    await quality(page).fill('35');
    await quality(page).fill('40');
    await expect.poll(() => stored(worker)).toMatchObject({ screenshotQuality: 40 });
    await expect(quality(page)).toHaveValue('40');
    await expect(problems(page)).toHaveCount(0);
  });

  test('leaves the one before it, which took longer', async ({ context, worker }) => {
    await store(worker, { screenshotFormat: 'jpeg' });
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 600 }, { wait: 0, fails: true }]);
    await quality(page).fill('35');
    await quality(page).fill('40');
    await expect.poll(() => stored(worker)).toMatchObject({ screenshotQuality: 35 });
    await expect(problems(page)).toHaveText(en.optionsSaveFailed.message);
    await expect(quality(page)).toHaveValue('35');
    await expect(page.locator('output')).toHaveText('35%');
  });
});

test.describe('changes made elsewhere', () => {
  test('appear in an open page', async ({ context, worker }) => {
    const [page, other] = [await openOptions(context, worker), await openOptions(context, worker)];
    await field(other, 'enableAutoTagging').check();
    await expect(field(page, 'enableAutoTagging')).toBeChecked();
    await field(other, 'screenshotFormat').selectOption('webp');
    await expect(field(page, 'screenshotFormat')).toHaveValue('webp');
    await expect(quality(page)).toBeEnabled();
    await quality(other).fill('25');
    await expect(page.locator('output')).toHaveText('25%');
    await worker.evaluate(() => chrome.storage.sync.clear());
    await expect.poll(() => shown(page)).toEqual(DEFAULTS);
  });

  for (const [what, back] of [
    ['wait until the slider is released', true],
    ['do not count more than where the slider is released', false],
  ] as const)
    test(what, async ({ context, worker }) => {
      await store(worker, { screenshotFormat: 'jpeg' });
      const page = await openOptions(context, worker);
      const { x, y, width, height } = (await quality(page).boundingBox())!;
      const at = (part: number) => page.mouse.move(x + width * part, y + height / 2);
      await at(0.88);
      await page.mouse.down();
      await expect(quality(page)).toHaveValue('90');
      if (!back) {
        await at(0.5);
        await expect(quality(page)).toHaveValue('55');
      }
      await store(worker, { screenshotQuality: 20, screenshotFormat: 'png' });
      // Nothing tells that nothing happens.
      await page.waitForTimeout(400);
      await expect(quality(page)).toHaveValue(back ? '90' : '55');
      await expect(quality(page)).toBeEnabled();
      await page.mouse.up();
      await expect(quality(page)).toBeDisabled();
      await expect(quality(page)).toHaveValue(back ? '20' : '55');
      expect(await stored(worker)).toEqual({
        screenshotFormat: 'png',
        screenshotQuality: back ? 20 : 55,
      });
    });

  test('do not take back a change that is still being stored', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 800 }]);
    await field(page, 'enableFrontMatter').uncheck();
    await store(worker, { enableAutoTagging: true });
    await page.waitForTimeout(300);
    // Now, not after waiting for it
    expect(await field(page, 'enableFrontMatter').isChecked()).toBe(false);
    // It shows afterwards.
    await expect(field(page, 'enableAutoTagging')).toBeChecked();
    await expect(field(page, 'enableFrontMatter')).not.toBeChecked();
    expect(await stored(worker)).toEqual({ enableFrontMatter: false, enableAutoTagging: true });
  });
});

test.describe('if the settings cannot be read', () => {
  test('the page says so, shows the defaults, and stores changes', async ({ context, worker }) => {
    await store(worker, STORED);
    const page = await context.newPage();
    await page.addInitScript(breakSettings);
    await page.goto(new URL('/options.html', worker.url()).href);
    await expect(problems(page)).toHaveText(en.optionsLoadFailed.message);
    expect(await shown(page)).toEqual(DEFAULTS);
    await expect(page.locator('footer a')).toHaveCount(4);
    await field(page, 'enableFrontMatter').uncheck();
    await field(page, 'screenshotFormat').selectOption('jpeg');
    // The others keep what the user chose before.
    await expect.poll(() => stored(worker)).toEqual({ ...STORED, screenshotFormat: 'jpeg' });
    await expect(problems(page)).toHaveText(en.optionsLoadFailed.message);
  });

  test('the page shows them once they can be read', async ({ context, worker }) => {
    const page = await context.newPage();
    await page.addInitScript(() => {
      const { sync } = chrome.storage;
      const get = sync.get.bind(sync);
      sync.get = (async () => {
        sync.get = get;
        throw new Error('Corruption');
      }) as typeof sync.get;
    });
    await page.goto(new URL('/options.html', worker.url()).href);
    await expect(problems(page)).toHaveText(en.optionsLoadFailed.message);
    await store(worker, STORED);
    await expect.poll(() => shown(page)).toEqual({ ...DEFAULTS, ...CHOSEN });
    await expect(problems(page)).toHaveCount(0);
  });

  test('the popup works and saves with the defaults', async ({ context, worker, site }) => {
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const popup = await openPopup(context, worker, page);
    await worker.evaluate(breakSettings);
    await popup.addInitScript(breakSettings);
    await popup.reload();
    await expect(popup.frameLocator('#preview').locator('body')).toContainText('Pages on the web');
    await popup.locator('#markdownPreview').click();
    await popup.locator('#saveWholePageAsHtml').click();
    await expect(popup.locator('#status')).toHaveText('Saved How to keep web pages.md');
    const [file] = await savedFiles(worker);
    // Front matter is a default.
    expect(file!.content.toString()).toMatch(/^---\nurl: /);
  });
});

test('has the links and the version', async ({ context, worker }) => {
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
