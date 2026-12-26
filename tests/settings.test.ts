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
import {
  loadSettings,
  normalizeSubfolder,
  onSettingsChanged,
  readSettings,
  saveSetting,
  SETTINGS,
  updateSetting,
  type Settings,
} from '../src/shared/settings';

const DEFAULTS: Settings = {
  enableScreenshotEmbedding: true,
  enableFrontMatter: true,
  enableImageDataUrl: true,
  enableAutoTagging: false,
  screenshotFormat: 'png',
  screenshotQuality: 90,
  downloadSubfolder: '',
  alwaysAskWhereToSave: false,
  contextMenuAskFirst: false,
  contextMenuHiddenItems: [],
};

beforeEach(() => fakeBrowser.reset());

describe('SETTINGS', () => {
  it('lists every setting in the order of the settings page', () => {
    expect(SETTINGS.map((s) => [s.section, s.key, s.control, s.labelKey])).toEqual([
      ['saving', 'downloadSubfolder', 'text', 'optionsSubfolder'],
      ['saving', 'alwaysAskWhereToSave', 'checkbox', 'optionsAlwaysAsk'],
      ['saving', 'enableImageDataUrl', 'checkbox', 'optionsImageDataUrl'],
      ['saving', 'enableScreenshotEmbedding', 'checkbox', 'optionsScreenshotEmbedding'],
      ['saving', 'enableFrontMatter', 'checkbox', 'optionsFrontMatter'],
      ['screenshots', 'screenshotFormat', 'select', 'optionsScreenshotFormat'],
      ['screenshots', 'screenshotQuality', 'range', 'optionsScreenshotQuality'],
      ['tags', 'enableAutoTagging', 'checkbox', 'optionsAutoTagging'],
      ['menu', 'contextMenuAskFirst', 'choice', 'optionsMenuWhenSaving'],
      ['menu', 'contextMenuHiddenItems', 'checklist', 'optionsMenuItems'],
    ]);
    expect(SETTINGS.filter((s) => s.experimental).map((s) => s.key)).toEqual(['enableAutoTagging']);
    expect(Object.fromEntries(SETTINGS.map((s) => [s.key, s.default]))).toEqual(DEFAULTS);
  });
});

describe('the choices of a setting', () => {
  const find = (key: keyof Settings) => SETTINGS.find((s) => s.key === key)!;

  it('are what the setting accepts', () => {
    const { options, isValid } = find('screenshotFormat');
    expect(options).toEqual({ png: 'PNG', webp: 'WebP', jpeg: 'JPEG' });
    for (const value of Object.keys(options!)) expect(isValid(value)).toBe(true);
    expect(isValid('toString')).toBe(false);
  });

  it('go from the lowest to the highest number in steps', () => {
    const { range, isValid } = find('screenshotQuality');
    const { min, max, step } = range!;
    expect([min, max, step]).toEqual([10, 100, 5]);
    for (const value of [min, min + step, max]) expect(isValid(value)).toBe(true);
    for (const value of [min - step, min + 1, max + step]) expect(isValid(value)).toBe(false);
  });
});

describe('when the browser cannot read them', () => {
  beforeEach(() => {
    vi.spyOn(browser.storage.sync, 'get').mockRejectedValue(new Error('Corruption') as never);
  });
  afterEach(() => vi.restoreAllMocks());

  it('loadSettings says so in the log and gives the defaults', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await loadSettings()).toEqual(DEFAULTS);
    expect(warn).toHaveBeenCalledWith(expect.any(String), new Error('Corruption'));
  });

  it('readSettings fails', () => expect(readSettings()).rejects.toThrow('Corruption'));
});

describe('loadSettings', () => {
  it('gives the defaults when nothing is stored', async () => {
    expect(await loadSettings()).toEqual(DEFAULTS);
  });

  it('keeps the choices of a 4.1.7 user and ignores dropped keys', async () => {
    await browser.storage.sync.set({
      enableFrontMatter: false,
      enableAutoTagging: true,
      enableOpenLocationCode: false,
      enableAutomaticScreenshotTagging: false,
    });
    expect(await loadSettings()).toEqual({
      ...DEFAULTS,
      enableFrontMatter: false,
      enableAutoTagging: true,
    });
  });

  it('keeps valid values of every setting', async () => {
    const chosen: Settings = {
      enableScreenshotEmbedding: false,
      enableFrontMatter: false,
      enableImageDataUrl: false,
      enableAutoTagging: true,
      screenshotFormat: 'jpeg',
      screenshotQuality: 10,
      downloadSubfolder: 'Clips/記事',
      alwaysAskWhereToSave: true,
      contextMenuAskFirst: true,
      contextMenuHiddenItems: ['image-save'],
    };
    await browser.storage.sync.set({ ...chosen });
    expect(await loadSettings()).toEqual(chosen);
  });

  it.each([
    ['enableFrontMatter', 'false'],
    ['enableAutoTagging', 1],
    ['screenshotFormat', 'gif'],
    ['screenshotQuality', 'high'],
    ['screenshotQuality', 5],
    ['screenshotQuality', 105],
    ['screenshotQuality', 87],
    ['downloadSubfolder', '../up'],
    ['downloadSubfolder', ' Clips '],
    ['downloadSubfolder', 'a\\b'],
    ['downloadSubfolder', 5],
    ['contextMenuHiddenItems', 'image-save'],
    ['contextMenuHiddenItems', [1]],
  ])('replaces only an invalid %s (%j) with its default', async (key, value) => {
    const other: Partial<Settings> = { alwaysAskWhereToSave: true };
    await browser.storage.sync.set({ [key]: value, ...other });
    expect(await loadSettings()).toEqual({ ...DEFAULTS, ...other });
  });

  it('does not let a caller change the defaults', async () => {
    (await loadSettings()).contextMenuHiddenItems.push('edit');
    const hidden = SETTINGS.find((s) => s.key === 'contextMenuHiddenItems')!;
    (hidden.default as string[]).push('edit');
    expect(hidden.default).toEqual([]);
    expect((await loadSettings()).contextMenuHiddenItems).toEqual([]);
  });
});

describe('saveSetting', () => {
  it('writes to synced storage under the setting name', async () => {
    await saveSetting('screenshotQuality', 55);
    expect(await browser.storage.sync.get('screenshotQuality')).toEqual({ screenshotQuality: 55 });
  });
});

describe('updateSetting', () => {
  // jsdom has none.
  const locks = {
    last: Promise.resolve() as Promise<unknown>,
    request(_name: string, work: () => Promise<unknown>) {
      const result = this.last.then(work);
      this.last = result.catch(() => {});
      return result;
    },
  };
  beforeEach(() => vi.stubGlobal('navigator', { locks }));
  afterEach(() => vi.unstubAllGlobals());

  const hide = (id: string) => updateSetting('contextMenuHiddenItems', (hidden) => [...hidden, id]);

  it('changes the value that is stored by then', async () => {
    await saveSetting('contextMenuHiddenItems', ['edit']);
    expect(await hide('page-html')).toEqual(['edit', 'page-html']);
    expect(await browser.storage.sync.get()).toEqual({ contextMenuHiddenItems: ['edit', 'page-html'] });
  });

  it('loses none of two changes at once', async () => {
    await Promise.all([hide('page-html'), hide('edit')]);
    expect(await loadSettings()).toMatchObject({ contextMenuHiddenItems: ['page-html', 'edit'] });
  });

  it('stores nothing if it cannot know what is stored', async () => {
    const get = vi.spyOn(browser.storage.sync, 'get').mockRejectedValue(new Error('Corruption') as never);
    const set = vi.spyOn(browser.storage.sync, 'set');
    await expect(hide('edit')).rejects.toThrow('Corruption');
    expect(set).not.toHaveBeenCalled();
    get.mockRestore();
    set.mockRestore();
  });
});

describe('onSettingsChanged', () => {
  it('reports changes to synced settings only', async () => {
    const callback = vi.fn();
    onSettingsChanged(callback);

    await browser.storage.local.set({ enableFrontMatter: false });
    await browser.storage.sync.set({ somethingElse: 1 });
    expect(callback).not.toHaveBeenCalled();

    await browser.storage.sync.set({ enableFrontMatter: false });
    expect(callback).toHaveBeenCalledTimes(1);
  });
});

describe('normalizeSubfolder', () => {
  it.each([
    [' Clips/Articles/ ', 'Clips/Articles'],
    ['Clips\\Articles', 'Clips/Articles'],
    ['', ''],
    ['   ', ''],
    ['Αποκόμματα/記事', 'Αποκόμματα/記事'],
    ['My clips/v1.2', 'My clips/v1.2'],
    // the limit is per folder
    [`${'x'.repeat(240)}/${'y'.repeat(240)}`, `${'x'.repeat(240)}/${'y'.repeat(240)}`],
  ])('accepts %j', (input, value) => {
    expect(normalizeSubfolder(input)).toEqual({ ok: true, value });
  });

  it.each([
    '/abs', '\\abs', 'C:\\x', 'C:/x', '/', '..', 'a/../b', 'a//b', 'a//', 'a:b', '.hidden', '~x',
    'CON', 'a/nul.txt', 'a /b', 'a./b', 'a/ b', 'a\nb', 'a\u200db', 'a\ud800b', 'a\ufffeb',
    'Clips.url', 'x.DESKTOP', 'x.scf/a', 'a\u00a0b', 'a~', 'a/b~', 'x.lnk/a', 'My.Local',
    'a.{CLSID}', 'Desktop.ini', 'a/thumbs.db', `a/${'é'.repeat(121)}`,
  ])('rejects %j', (bad) => {
    expect(normalizeSubfolder(bad)).toEqual({ ok: false });
  });
});
