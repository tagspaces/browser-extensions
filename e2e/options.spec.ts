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


import type { BrowserContext, Locator, Page, Worker } from '@playwright/test';
import type { browser } from 'wxt/browser';
import en from '../_locales/en/messages.json' with { type: 'json' };
import { expect, test } from './fixture';
import {
  clickMenu,
  openPopup,
  savedFiles,
  sendJob,
  sourceOf,
  textsOutside,
  useLongWords,
} from './helpers';

// In functions that run in the extension
declare const chrome: typeof browser;

const ITEMS = [
  'selection-html',
  'selection-markdown',
  'page-html',
  'page-markdown',
  'page-complete',
  'page-screenshot',
  'page-full-screenshot',
  'page-bookmark',
  'image-save',
  'link-bookmark',
  'edit',
];

const DEFAULTS = {
  downloadSubfolder: '',
  alwaysAskWhereToSave: false,
  enableImageDataUrl: true,
  enableScreenshotEmbedding: true,
  enableFrontMatter: true,
  screenshotFormat: 'png',
  screenshotQuality: '90',
  enableAutoTagging: false,
  contextMenuAskFirst: 'false',
  // Those without a check mark
  contextMenuHiddenItems: [] as string[],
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
  page.evaluate(() => {
    const values: Record<string, unknown> = { contextMenuHiddenItems: [] };
    for (const { name, type, value, checked } of document.querySelectorAll<HTMLInputElement>('[name]'))
      if (name === 'contextMenuHiddenItems') {
        if (!checked) (values[name] as string[]).push(value);
      } else if (type === 'checkbox') values[name] = checked;
      else if (type !== 'radio' || checked) values[name] = value;
    return values;
  });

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

test('has its settings in four sections, with the defaults', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  const groups = [];
  for (const group of await page.locator('section').all()) {
    const title = (await group.getByRole('heading').textContent())!;
    await expect(page.getByRole('group', { name: title, exact: true })).toHaveCount(1);
    const names = await group
      .locator('[name]')
      .evaluateAll((all) => all.map((each) => each.getAttribute('name')));
    groups.push([title, [...new Set(names)]]);
  }
  expect(groups).toEqual([
    ['Saving', ['downloadSubfolder', 'alwaysAskWhereToSave', 'enableImageDataUrl', 'enableScreenshotEmbedding', 'enableFrontMatter']],
    ['Screenshots', ['screenshotFormat', 'screenshotQuality']],
    ['Tags', ['enableAutoTagging']],
    ['Right-click menu', ['contextMenuAskFirst', 'contextMenuHiddenItems']],
  ]);
  expect(await shown(page)).toEqual(DEFAULTS);
  // Opening the page stores nothing.
  expect(await stored(worker)).toEqual({});
});

test('every control has its text as a label', async ({ context, worker }) => {
  const page = await openOptions(context, worker);
  await expect(page.getByRole('textbox', { name: en.optionsSubfolder.message })).toBeVisible();
  for (const label of [
    en.optionsAlwaysAsk,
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
  const choice = page.getByRole('group', { name: en.optionsMenuWhenSaving.message });
  await expect(choice.getByRole('radio')).toHaveCount(2);
  await expect(choice.getByRole('radio', { name: 'Save immediately' })).toBeChecked();
  await expect(choice.getByRole('radio', { name: 'Ask for title and tags first' })).not.toBeChecked();
  const items = page.getByRole('group', { name: en.optionsMenuItems.message });
  // In the order and with the texts of the menu
  await expect(items.locator('label')).toHaveText([
    'Save selection as HTML',
    'Save selection as Markdown',
    'Save page as HTML',
    'Save page as Markdown',
    'Save complete page',
    'Screenshot: visible area',
    'Screenshot: full page',
    'Save bookmark',
    'Save image',
    'Save link as bookmark',
    'Edit and save…',
  ]);
  for (const label of await items.locator('label').allTextContents())
    await expect(items.getByRole('checkbox', { name: label, exact: true })).toBeChecked();
  // Only for Firefox
  await expect(page.getByText('PDF')).toHaveCount(0);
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
    'alwaysAskWhereToSave',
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

test.describe('the subfolder', () => {
  const TITLE = 'How to keep web pages';
  const folder = (page: Page) => page.getByRole('textbox', { name: en.optionsSubfolder.message });
  const type = async (page: Page, text: string) => {
    await folder(page).fill(text);
    await page.keyboard.press('Tab');
  };

  /** Types with nobody pretending that the page always has the focus, and goes elsewhere. */
  const reallySwitch = async (context: BrowserContext, page: Page) => {
    const session = await context.newCDPSession(page);
    await session.send('Emulation.setFocusEmulationEnabled', { enabled: false });
    const other = await context.newPage();
    const isFocused = () => page.evaluate(() => document.hasFocus());
    await page.bringToFront();
    await expect.poll(isFocused).toBe(true);
    return {
      away: async () => {
        await other.bringToFront();
        await expect.poll(isFocused).toBe(false);
      },
      back: async () => {
        await page.bringToFront();
        await expect.poll(isFocused).toBe(true);
      },
    };
  };

  for (const [first, half, rest, whole] of [
    ['Clips/', 'Clips', 'Web', 'Clips/Web'],
    ['My ', 'My', 'clips', 'My clips'],
  ] as const)
    test(`keeps "${first}" while the user is in another tab`, async ({ context, worker }) => {
      const page = await openOptions(context, worker);
      const { away, back } = await reallySwitch(context, page);
      await folder(page).focus();
      await page.keyboard.type(first);
      await away();
      await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: half });
      // Nothing tells that nothing happens.
      await page.waitForTimeout(200);
      await expect(folder(page)).toHaveValue(first);
      await back();
      await expect(folder(page)).toBeFocused();
      await page.keyboard.type(rest);
      await expect(folder(page)).toHaveValue(whole);
      await page.keyboard.press('Tab');
      await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: whole });

      // Back again, but with nothing to add
      for (const key of ['Tab', 'Enter']) {
        await folder(page).fill('Other/');
        await away();
        await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Other' });
        await back();
        await expect(folder(page)).toHaveValue('Other/');
        await page.keyboard.press(key);
        await expect(folder(page)).toHaveValue('Other');
        await type(page, whole);
        await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: whole });
      }
    });

  test('keeps it also if the user is back before it is stored', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    const { away, back } = await reallySwitch(context, page);
    await planSets(page, [{ wait: 600 }]);
    await folder(page).focus();
    await page.keyboard.type('Clips/');
    await away();
    await back();
    expect(await stored(worker)).toEqual({});
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips' });
    await page.waitForTimeout(200);
    await expect(folder(page)).toHaveValue('Clips/');
  });

  test('keeps what was typed after Enter as well', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    const { away, back } = await reallySwitch(context, page);
    await planSets(page, [{ wait: 600 }]);
    await folder(page).focus();
    await page.keyboard.type('Clips');
    await page.keyboard.press('Enter');
    await page.keyboard.type('/');
    await away();
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips' });
    await page.waitForTimeout(200);
    await back();
    await expect(folder(page)).toHaveValue('Clips/');
  });

  test('keeps an invalid text, with the reason, while the user is in another tab', async ({
    context,
    worker,
  }) => {
    const page = await openOptions(context, worker);
    const { away, back } = await reallySwitch(context, page);
    await folder(page).focus();
    await page.keyboard.type('Clips//');
    await away();
    await expect(problems(page)).toHaveText(en.optionsSubfolderInvalid.message);
    await expect(folder(page)).toHaveValue('Clips//');
    await back();
    await page.keyboard.press('Backspace');
    await page.keyboard.type('Web');
    await page.keyboard.press('Tab');
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips/Web' });
    await expect(problems(page)).toHaveCount(0);
  });

  for (const key of ['Tab', 'Enter'])
    test(`is not stored if a wrong text is only taken back (${key})`, async ({ context, worker }) => {
      await store(worker, { downloadSubfolder: 'Old' });
      const page = await openOptions(context, worker);
      await type(page, 'a//b');
      await expect(problems(page)).toHaveCount(1);
      await store(worker, { downloadSubfolder: 'New' });
      await folder(page).fill('Old');
      await page.keyboard.press(key);
      await expect(folder(page)).toHaveValue('New');
      await expect(problems(page)).toHaveCount(0);
      await expect(folder(page)).not.toHaveAttribute('aria-invalid');
      expect(await stored(worker)).toEqual({ downloadSubfolder: 'New' });
    });

  test('can go back while the text before it is being stored', async ({ context, worker }) => {
    await store(worker, { downloadSubfolder: 'Old' });
    const page = await openOptions(context, worker);
    // Taken back at once, and after a wrong one
    for (const between of [[], ['a//b']]) {
      await planSets(page, [{ wait: 400 }]);
      for (const text of ['New', ...between]) await type(page, text);
      if (between.length)
        await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'New' });
      await type(page, 'Old');
      await page.waitForTimeout(700);
      expect(await stored(worker)).toEqual({ downloadSubfolder: 'Old' });
      await expect(folder(page)).toHaveValue('Old');
      await expect(problems(page)).toHaveCount(0);
    }
  });

  test('is stored in its proper form, which the field then shows', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    for (const [text, value] of [
      ['Clips', 'Clips'],
      ['  Clips/Articles/ ', 'Clips/Articles'],
      ['Clips\\Web', 'Clips/Web'],
      ['記事/猫', '記事/猫'],
      ['  ', ''],
    ] as const) {
      await type(page, text);
      await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: value });
      await expect(folder(page)).toHaveValue(value);
      await expect(problems(page)).toHaveCount(0);
    }
    // Without leaving the field
    await folder(page).fill('A\\B');
    await page.keyboard.press('Enter');
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'A/B' });
    await expect(folder(page)).toHaveValue('A/B');
    await page.reload();
    await expect(folder(page)).toHaveValue('A/B');
  });

  test('is not stored if it is none, and stays with the reason', async ({ context, worker }) => {
    await store(worker, { downloadSubfolder: 'Clips' });
    const page = await openOptions(context, worker);
    for (const text of ['..', '/abs', 'C:\\x', 'a//b', 'Clips.url', 'a/x.lnk', 'x.DESKTOP', 'CON']) {
      await type(page, text);
      await expect(problems(page)).toHaveText(en.optionsSubfolderInvalid.message);
      await expect(folder(page)).toHaveValue(text);
      await expect(folder(page)).toHaveAttribute('aria-invalid', 'true');
      await expect(folder(page)).toHaveAccessibleDescription(en.optionsSubfolderInvalid.message);
      expect(await stored(worker)).toEqual({ downloadSubfolder: 'Clips' });
    }
    // Another setting does not take the text away.
    await field(page, 'enableFrontMatter').uncheck();
    await expect.poll(() => stored(worker)).toMatchObject({ enableFrontMatter: false });
    await page.waitForTimeout(200);
    await expect(folder(page)).toHaveValue('CON');
    await expect(problems(page)).toHaveText(en.optionsSubfolderInvalid.message);

    // Back to what is stored
    await type(page, 'Clips');
    await expect(problems(page)).toHaveCount(0);
    await expect(folder(page)).not.toHaveAttribute('aria-invalid');
    await expect(folder(page)).toHaveAccessibleDescription('');
    await type(page, '');
    await expect.poll(() => stored(worker)).toMatchObject({ downloadSubfolder: '' });
  });

  test('is where the next save goes', async ({ context, worker, site }) => {
    const options = await openOptions(context, worker);
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    const source = await sourceOf(worker, page);
    await options.bringToFront();
    await type(options, 'Clips/記事');
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips/記事' });
    expect(await sendJob(options, { action: 'bookmark', source })).toMatchObject({ ok: true });
    // The old one goes on.
    await type(options, 'Clips/..');
    await expect(problems(options)).toHaveCount(1);
    expect(await sendJob(options, { action: 'html', source })).toMatchObject({ ok: true });
    const files = await savedFiles(worker);
    expect(files.map(({ name }) => name)).toEqual([
      `Clips/記事/${TITLE}.html`,
      `Clips/記事/${TITLE}.html`,
    ]);
    // Only a bookmark has the address in its heading.
    const headings = files.map(({ content }) => content.toString().includes('<h1 dir="auto"><a href="http'));
    expect(headings).toEqual([true, false]);
  });

  test('is not replaced while it is typed', async ({ context, worker }) => {
    await store(worker, { downloadSubfolder: 'Old' });
    const [page, other] = [await openOptions(context, worker), await openOptions(context, worker)];
    await folder(page).focus();
    await page.keyboard.press('End');
    await page.keyboard.type('/Web');
    await type(other, 'New');
    await field(other, 'enableFrontMatter').uncheck();
    // The others go on following.
    await expect(field(page, 'enableFrontMatter')).not.toBeChecked();
    await expect(folder(page)).toHaveValue('Old/Web');
    expect(await stored(worker)).toMatchObject({ downloadSubfolder: 'New' });
    // The one who finishes last counts.
    await page.keyboard.type('site');
    await page.keyboard.press('Tab');
    await expect(folder(other)).toHaveValue('Old/Website');
    expect(await stored(worker)).toMatchObject({ downloadSubfolder: 'Old/Website' });
  });

  test('follows a change elsewhere once a field without a change is left', async ({
    context,
    worker,
  }) => {
    await store(worker, { downloadSubfolder: 'Old' });
    const page = await openOptions(context, worker);
    for (const [typed, value] of [['', 'New'], ['x', 'Newer']] as const) {
      await folder(page).focus();
      const before = await folder(page).inputValue();
      await store(worker, { downloadSubfolder: value });
      await page.waitForTimeout(200);
      await expect(folder(page)).toHaveValue(before);
      await page.keyboard.type(typed);
      if (typed) await page.keyboard.press('Backspace');
      await page.keyboard.press('Tab');
      await expect(folder(page)).toHaveValue(value);
      expect(await stored(worker)).toEqual({ downloadSubfolder: value });
    }
  });

  test('keeps an invalid text when it changes elsewhere', async ({ context, worker }) => {
    const [page, other] = [await openOptions(context, worker), await openOptions(context, worker)];
    await type(page, 'a//b');
    await expect(problems(page)).toHaveCount(1);
    await type(other, 'New');
    await field(other, 'enableFrontMatter').uncheck();
    await expect(field(page, 'enableFrontMatter')).not.toBeChecked();
    await expect(folder(page)).toHaveValue('a//b');
    await expect(problems(page)).toHaveText(en.optionsSubfolderInvalid.message);
    expect(await stored(worker)).toMatchObject({ downloadSubfolder: 'New' });
    await type(page, 'a/b');
    await expect(folder(other)).toHaveValue('a/b');
    await expect(problems(page)).toHaveCount(0);
    await type(other, 'c');
    await expect(folder(page)).toHaveValue('c');
  });

  test('keeps what was typed while the text before it was being stored', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 400 }]);
    await folder(page).fill('Clips/');
    await page.keyboard.press('Enter');
    await page.keyboard.type('Web');
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips' });
    await page.waitForTimeout(200);
    await expect(folder(page)).toHaveValue('Clips/Web');
    await page.keyboard.press('Tab');
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips/Web' });
  });

  test('shows its proper form also if more was typed and taken back', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 400 }]);
    await folder(page).fill('Clips/');
    await page.keyboard.press('Enter');
    await page.keyboard.type('W');
    await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips' });
    await page.waitForTimeout(200);
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Tab');
    await expect(folder(page)).toHaveValue('Clips');
    await store(worker, { downloadSubfolder: 'New' });
    await expect(folder(page)).toHaveValue('New');
  });

  test('stays in the field if it could not be stored, and Enter tries again', async ({
    context,
    worker,
  }) => {
    await store(worker, { downloadSubfolder: 'Old' });
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 0, fails: true }]);
    await type(page, 'Clips');
    await expect(problems(page)).toHaveText(en.optionsSaveFailed.message);
    await expect(folder(page)).not.toHaveAttribute('aria-invalid');
    await expect(folder(page)).toHaveAccessibleDescription(en.optionsSaveFailed.message);
    // Also when something else changes
    await store(worker, { enableFrontMatter: false });
    await expect(field(page, 'enableFrontMatter')).not.toBeChecked();
    await expect(folder(page)).toHaveValue('Clips');
    await expect(problems(page)).toHaveText(en.optionsSaveFailed.message);
    await folder(page).press('Enter');
    await expect.poll(() => stored(worker)).toMatchObject({ downloadSubfolder: 'Clips' });
    await expect(problems(page)).toHaveCount(0);
    await expect(folder(page)).toHaveAccessibleDescription('');
  });

  for (const [how, leave] of [
    ['closed', (page: Page) => page.close()],
    ['loaded again', (page: Page) => page.reload()],
  ] as const)
    test(`is stored when the page is ${how} right after typing`, async ({ context, worker }) => {
      const page = await openOptions(context, worker);
      await folder(page).pressSequentially('Clips/');
      await leave(page);
      await expect.poll(() => stored(worker)).toEqual({ downloadSubfolder: 'Clips' });
      const again = await openOptions(context, worker);
      await folder(again).pressSequentially('/..');
      await leave(again);
      await store(worker, { enableFrontMatter: false });
      expect(await stored(worker)).toEqual({ downloadSubfolder: 'Clips', enableFrontMatter: false });
    });
});

test.describe('the right-click menu', () => {
  const box = (page: Page, id: string) => page.locator(`[value="${id}"]`);
  const hidden = async (worker: Worker) => (await stored(worker)).contextMenuHiddenItems;
  /** The items that the browser has. It refuses to change one that is not there. */
  const menu = (worker: Worker) =>
    worker.evaluate(async (ids) => {
      const there: string[] = [];
      for (const id of ids)
        await chrome.contextMenus.update(id, {}).then(
          () => there.push(id),
          () => {},
        );
      return there;
    }, ITEMS);

  test('loses the items without a check mark at once', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    await box(page, 'page-html').uncheck();
    await expect.poll(() => menu(worker)).toEqual(ITEMS.filter((id) => id !== 'page-html'));
    expect(await stored(worker)).toEqual({ contextMenuHiddenItems: ['page-html'] });
    await page.reload();
    await expect(box(page, 'page-html')).not.toBeChecked();
    await box(page, 'page-html').check();
    await expect.poll(() => menu(worker)).toEqual(ITEMS);
    expect(await hidden(worker)).toEqual([]);
  });

  test('follows many quick clicks, down to no item at all', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    /** In one go: no click waits for the one before it. */
    const click = (ids: string[]) =>
      page.evaluate((all) => {
        for (const id of all) document.querySelector<HTMLElement>(`[value="${id}"]`)!.click();
      }, ids);
    await click(ITEMS);
    await expect.poll(async () => ((await hidden(worker)) as string[])?.length).toBe(ITEMS.length);
    await expect.poll(() => menu(worker)).toEqual([]);
    expect(((await hidden(worker)) as string[]).sort()).toEqual([...ITEMS].sort());
    // One of them three times
    await click(['edit', 'page-html', 'edit', 'image-save', 'edit']);
    const visible = ['page-html', 'image-save', 'edit'];
    await expect.poll(() => menu(worker)).toEqual(visible);
    const others = ITEMS.filter((id) => !visible.includes(id));
    expect(await shown(page)).toEqual({ ...DEFAULTS, contextMenuHiddenItems: others });
  });

  test('keeps the hidden items of other versions', async ({ context, worker }) => {
    await store(worker, { contextMenuHiddenItems: ['from-6.0', 'page-html'] });
    const page = await openOptions(context, worker);
    expect(await shown(page)).toMatchObject({ contextMenuHiddenItems: ['page-html'] });
    await box(page, 'edit').uncheck();
    await expect.poll(() => hidden(worker)).toEqual(['from-6.0', 'page-html', 'edit']);
    await box(page, 'page-html').check();
    await expect.poll(() => hidden(worker)).toEqual(['from-6.0', 'edit']);
  });

  test('has the changes of two open pages', async ({ context, worker }) => {
    const [page, other] = [await openOptions(context, worker), await openOptions(context, worker)];
    // The first has read the list when the second one comes.
    await planSets(page, [{ wait: 500 }]);
    await box(page, 'page-html').uncheck();
    await box(other, 'edit').uncheck();
    await expect.poll(() => hidden(worker)).toEqual(['page-html', 'edit']);
    for (const each of [page, other])
      await expect
        .poll(() => shown(each))
        .toEqual({ ...DEFAULTS, contextMenuHiddenItems: ['page-html', 'edit'] });
  });

  test('tells of a click that could not be stored, also if the next one was', async ({
    context,
    worker,
  }) => {
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 200, fails: true }]);
    await box(page, 'page-html').uncheck();
    await box(page, 'edit').uncheck();
    await expect.poll(() => hidden(worker)).toEqual(['edit']);
    await expect(box(page, 'page-html')).toBeChecked();
    await expect(problems(page)).toHaveText(en.optionsSaveFailed.message);
    await box(page, 'page-html').uncheck();
    await expect.poll(() => hidden(worker)).toEqual(['edit', 'page-html']);
    await expect(problems(page)).toHaveCount(0);
  });

  test('keeps its list if that cannot be read', async ({ context, worker }) => {
    await store(worker, { contextMenuHiddenItems: ['edit'] });
    const page = await context.newPage();
    await page.addInitScript(breakSettings);
    await page.goto(new URL('/options.html', worker.url()).href);
    await box(page, 'page-html').click();
    await expect(problems(page)).toHaveText([
      en.optionsLoadFailed.message,
      en.optionsSaveFailed.message,
    ]);
    await expect(box(page, 'page-html')).toBeChecked();
    expect(await hidden(worker)).toEqual(['edit']);
  });

  test('saves at once, or asks first', async ({ context, worker, site }) => {
    const options = await openOptions(context, worker);
    const page = await context.newPage();
    await page.goto(site.url('article.html'));
    await options.getByRole('radio', { name: 'Ask for title and tags first' }).check();
    await expect.poll(() => stored(worker)).toEqual({ contextMenuAskFirst: true });
    const opened = context.waitForEvent('page');
    await clickMenu(worker, page, 'page-bookmark');
    const window = await opened;
    await expect(window.locator('#saveConfirmed')).toBeVisible();
    await window.close();
    expect(await savedFiles(worker)).toEqual([]);

    await options.reload();
    await expect(options.getByRole('radio', { name: 'Ask for title' })).toBeChecked();
    await options.getByRole('radio', { name: 'Save immediately' }).check();
    await expect.poll(() => stored(worker)).toEqual({ contextMenuAskFirst: false });
    await clickMenu(worker, page, 'page-bookmark');
    await expect.poll(async () => (await savedFiles(worker)).length).toBe(1);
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
  for (const [name, get, change] of [
    ['a checkbox', (page: Page) => field(page, 'enableFrontMatter'), (it: Locator) => it.click()],
    ['a list', (page: Page) => field(page, 'screenshotFormat'), (it: Locator) => it.selectOption('webp')],
    ['the slider', quality, (it: Locator) => it.fill('35')],
    [
      'radio buttons',
      (page: Page) => page.getByRole('group', { name: en.optionsMenuWhenSaving.message }),
      (it: Locator) => it.getByRole('radio').last().click(),
    ],
    ['an item of the menu', (page: Page) => page.locator('[value="edit"]'), (it: Locator) => it.click()],
  ] as const)
    test(`has its reason linked to ${name}`, async ({ context, worker }) => {
      await store(worker, { screenshotFormat: 'jpeg' });
      const page = await openOptions(context, worker);
      await planSets(page, [{ wait: 0, fails: true }]);
      const control = get(page);
      await change(control);
      await expect(control).toHaveAccessibleDescription(en.optionsSaveFailed.message);
      await expect(page.locator('[aria-describedby]')).toHaveCount(1);
      await change(control);
      await expect(control).toHaveAccessibleDescription('');
      await expect(problems(page)).toHaveCount(0);
    });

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
  test('end the message about one that could not be stored', async ({ context, worker }) => {
    const page = await openOptions(context, worker);
    await planSets(page, [{ wait: 0, fails: true }]);
    await field(page, 'enableFrontMatter').click();
    await expect(problems(page)).toHaveText(en.optionsSaveFailed.message);
    // That of another setting does not.
    await store(worker, { enableAutoTagging: true });
    await expect(field(page, 'enableAutoTagging')).toBeChecked();
    await expect(problems(page)).toHaveText(en.optionsSaveFailed.message);
    await store(worker, { enableFrontMatter: false });
    await expect(field(page, 'enableFrontMatter')).not.toBeChecked();
    await expect(problems(page)).toHaveCount(0);
  });

  test('appear after a click with another mouse button on the slider', async ({ context, worker }) => {
    await store(worker, { screenshotFormat: 'jpeg' });
    const page = await openOptions(context, worker);
    await quality(page).hover();
    // Its release can go to the menu that the browser opens.
    await page.mouse.down({ button: 'right' });
    await store(worker, { screenshotQuality: 20 });
    await expect(quality(page)).toHaveValue('20');
    await page.mouse.up({ button: 'right' });
  });

  test('appear in an open page', async ({ context, worker }) => {
    const [page, other] = [await openOptions(context, worker), await openOptions(context, worker)];
    await field(other, 'enableAutoTagging').check();
    await expect(field(page, 'enableAutoTagging')).toBeChecked();
    await field(other, 'screenshotFormat').selectOption('webp');
    await expect(field(page, 'screenshotFormat')).toHaveValue('webp');
    await expect(quality(page)).toBeEnabled();
    await quality(other).fill('25');
    await expect(page.locator('output')).toHaveText('25%');
    await field(other, 'contextMenuAskFirst').last().check();
    await expect(field(page, 'contextMenuAskFirst').last()).toBeChecked();
    await other.locator('[value="edit"]').uncheck();
    await expect(page.locator('[value="edit"]')).not.toBeChecked();
    await field(other, 'downloadSubfolder').fill('Clips');
    await other.keyboard.press('Enter');
    await expect(field(page, 'downloadSubfolder')).toHaveValue('Clips');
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

for (const width of [320, 400])
  test(`has room for long words at ${width} pixels`, async ({ context, worker }) => {
    await context.addInitScript(useLongWords);
    const page = await context.newPage();
    await page.setViewportSize({ width, height: 900 });
    await page.goto(new URL('/options.html', worker.url()).href);
    await field(page, 'downloadSubfolder').fill('a//b');
    await page.keyboard.press('Tab');
    await expect(problems(page)).toHaveCount(1);
    expect(await textsOutside(page, '.setting')).toEqual([]);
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
  const focused = () =>
    page.evaluate(() => {
      const { name, value } = document.activeElement as HTMLInputElement;
      return name === 'contextMenuHiddenItems' ? value : name;
    });
  const reached = [];
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus-visible')).toHaveCSS('outline-style', 'solid');
  for (let name = await focused(); name; name = await focused()) {
    reached.push(name);
    if (name === 'downloadSubfolder') await page.keyboard.type('Clips/');
    if (name === 'enableFrontMatter') {
      await page.keyboard.press('Space');
      // Must not reload the page.
      await page.keyboard.press('Enter');
    }
    if (name === 'screenshotFormat') await page.keyboard.type('W');
    if (name === 'screenshotQuality') await page.keyboard.press('ArrowLeft');
    if (name === 'contextMenuAskFirst') await page.keyboard.press('ArrowDown');
    if (name === 'page-html' || name === 'edit') await page.keyboard.press('Space');
    await page.keyboard.press('Tab');
  }
  expect(reached).toEqual([
    'downloadSubfolder',
    'alwaysAskWhereToSave',
    'enableImageDataUrl',
    'enableScreenshotEmbedding',
    'enableFrontMatter',
    'screenshotFormat',
    'screenshotQuality',
    'enableAutoTagging',
    'contextMenuAskFirst',
    ...ITEMS,
  ]);
  await expect(page.getByRole('link', { name: 'License' })).toBeFocused();
  await expect
    .poll(() => stored(worker))
    .toEqual({
      downloadSubfolder: 'Clips',
      enableFrontMatter: false,
      screenshotFormat: 'webp',
      screenshotQuality: 85,
      contextMenuAskFirst: true,
      contextMenuHiddenItems: ['page-html', 'edit'],
    });
});
