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

import { isSafeName } from '@tagspaces/clip-core';
import { browser } from 'wxt/browser';

export interface Settings {
  enableScreenshotEmbedding: boolean;
  enableFrontMatter: boolean;
  enableImageDataUrl: boolean;
  enableAutoTagging: boolean;
  screenshotFormat: 'png' | 'webp' | 'jpeg';
  screenshotQuality: number;
  downloadSubfolder: string;
  alwaysAskWhereToSave: boolean;
  contextMenuAskFirst: boolean;
  contextMenuHiddenItems: string[];
}

export interface SettingDefinition<K extends keyof Settings = keyof Settings> {
  key: K;
  section: 'saving' | 'screenshots' | 'tags' | 'menu';
  control: 'checkbox' | 'text' | 'range' | 'select' | 'choice' | 'checklist';
  default: Settings[K];
  labelKey: string;
  experimental?: boolean;
  isValid(value: unknown): value is Settings[K];
}

// Ties each entry's default and check to the type of its key.
const define = <K extends keyof Settings>(definition: SettingDefinition<K>) => definition;

const isBoolean = (value: unknown): value is boolean => typeof value === 'boolean';

/** In the order of the settings page. The names and defaults are stored data. */
export const SETTINGS: readonly SettingDefinition[] = [
  define({
    key: 'downloadSubfolder',
    section: 'saving',
    control: 'text',
    default: '',
    labelKey: 'optionsSubfolder',
    isValid: (value): value is string => {
      if (typeof value !== 'string') return false;
      const result = normalizeSubfolder(value);
      return result.ok && result.value === value;
    },
  }),
  define({
    key: 'alwaysAskWhereToSave',
    section: 'saving',
    control: 'checkbox',
    default: false,
    labelKey: 'optionsAlwaysAsk',
    isValid: isBoolean,
  }),
  define({
    key: 'enableImageDataUrl',
    section: 'saving',
    control: 'checkbox',
    default: true,
    labelKey: 'optionsImageDataUrl',
    isValid: isBoolean,
  }),
  define({
    key: 'enableScreenshotEmbedding',
    section: 'saving',
    control: 'checkbox',
    default: true,
    labelKey: 'optionsScreenshotEmbedding',
    isValid: isBoolean,
  }),
  define({
    key: 'enableFrontMatter',
    section: 'saving',
    control: 'checkbox',
    default: true,
    labelKey: 'optionsFrontMatter',
    isValid: isBoolean,
  }),
  define({
    key: 'screenshotFormat',
    section: 'screenshots',
    control: 'select',
    default: 'png',
    labelKey: 'optionsScreenshotFormat',
    isValid: (value): value is Settings['screenshotFormat'] =>
      value === 'png' || value === 'webp' || value === 'jpeg',
  }),
  define({
    key: 'screenshotQuality',
    section: 'screenshots',
    control: 'range',
    default: 90,
    labelKey: 'optionsScreenshotQuality',
    // 10 to 100 in steps of 5
    isValid: (value): value is number =>
      typeof value === 'number' && value >= 10 && value <= 100 && value % 5 === 0,
  }),
  define({
    key: 'enableAutoTagging',
    section: 'tags',
    control: 'checkbox',
    default: false,
    labelKey: 'optionsAutoTagging',
    experimental: true,
    isValid: isBoolean,
  }),
  define({
    key: 'contextMenuAskFirst',
    section: 'menu',
    control: 'choice',
    default: false,
    labelKey: 'optionsMenuWhenSaving',
    isValid: isBoolean,
  }),
  define({
    key: 'contextMenuHiddenItems',
    section: 'menu',
    control: 'checklist',
    // A new array each time, so that no caller can change the default.
    get default(): string[] {
      return [];
    },
    labelKey: 'optionsMenuItems',
    isValid: (value): value is string[] =>
      Array.isArray(value) && value.every((item) => typeof item === 'string'),
  }),
];

/** Every setting, with the default in place of a missing or invalid value. */
export async function loadSettings(): Promise<Settings> {
  const stored = await browser.storage.sync.get(SETTINGS.map((setting) => setting.key));
  return Object.fromEntries(
    SETTINGS.map(({ key, isValid, default: fallback }) => {
      const value: unknown = stored[key];
      return [key, isValid(value) ? value : fallback];
    }),
  ) as unknown as Settings;
}

export async function saveSetting<K extends keyof Settings>(
  key: K,
  value: Settings[K],
): Promise<void> {
  await browser.storage.sync.set({ [key]: value });
}

export function onSettingsChanged(callback: () => void): void {
  browser.storage.onChanged.addListener((changes, area) => {
    if (area === 'sync' && SETTINGS.some((setting) => setting.key in changes)) callback();
  });
}

/** A folder path inside Downloads, written with `/`. Empty means Downloads itself. */
export function normalizeSubfolder(input: string): { ok: true; value: string } | { ok: false } {
  // A path with a drive letter is still rejected, by its colon.
  const path = input.trim().replaceAll('\\', '/');
  if (path === '') return { ok: true, value: '' };
  const value = path.replace(/\/$/, '');
  return value.split('/').every(isSafeName) ? { ok: true, value } : { ok: false };
}
