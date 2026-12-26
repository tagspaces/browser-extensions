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

import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import en from '../_locales/en/messages.json';

type Messages = Record<string, { message: string; description?: string }>;

const LANGUAGES = readdirSync('_locales').filter((name) => !name.startsWith('.'));
const messagesOf = (language: string): Messages =>
  JSON.parse(readFileSync(`_locales/${language}/messages.json`, 'utf8'));

const code = readdirSync('src', { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(ts|html)$/.test(entry.name))
  .map((entry) => `${entry.parentPath}/${entry.name}`)
  .concat('wxt.config.ts')
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n')
  .replace(/\/\*[^]*?\*\/|^\s*\/\/.*$/gm, '');
// t('key'), labelKey: 'key', data-i18n="key", data-i18n-title="key" and __MSG_key__
const USES = /\bt\('(\w+)'|\blabelKey: '(\w+)'|\bdata-i18n(?:-title)?="(\w+)"|__MSG_(\w+?)__/g;
const used = new Set(Array.from(code.matchAll(USES), (use) => use.slice(1).find(Boolean)!));

// Texts that can be the same as in English
const SAME = [
  'appName',
  'modeMarkdown',
  'optionsExperimental',
  'optionsSectionTags',
  'optionsTutorialLink',
];

it('has 35 languages', () => {
  expect(LANGUAGES).toHaveLength(35);
});

it('has exactly the texts that the code uses', () => {
  expect(Object.keys(en).sort()).toEqual([...used].sort());
});

describe.each(LANGUAGES)('%s', (language) => {
  const texts = messagesOf(language);
  const keysOf = (matches: (text: string, key: string) => boolean) =>
    Object.keys(texts).filter((key) => matches(texts[key]!.message, key));

  it('has a text for exactly the English keys', () => {
    expect(Object.keys(texts).sort()).toEqual(Object.keys(en).sort());
  });

  it('has no empty text', () => {
    expect(keysOf((text) => !text.trim())).toEqual([]);
  });

  // Chrome loads no extension with a placeholder that is not declared, in any language.
  it('has no placeholders and no HTML', () => {
    expect(keysOf((text) => /[$<>]|&#?\w+;/.test(text))).toEqual([]);
  });

  it('has texts for the right-click menu that fit into it', () => {
    expect(keysOf((text, key) => key.startsWith('menu') && [...text].length > 60)).toEqual([]);
  });

  it('has a description that Chrome accepts', () => {
    expect([...texts.appDesc!.message].length).toBeLessThanOrEqual(132);
  });

  it.skipIf(language === 'en')('has no English text left', () => {
    const english: Messages = en;
    const same = keysOf((text, key) => text.trim() === english[key]?.message.trim());
    expect(same.filter((key) => !SAME.includes(key))).toEqual([]);
  });
});

// "npm run update-i18n" makes it a copy.
it('has the same German texts in both folders', () => {
  expect(messagesOf('de')).toEqual(messagesOf('de_DE'));
});
