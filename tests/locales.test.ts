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

const sources = ['wxt.config.ts']
  .concat(readdirSync('src', { recursive: true, encoding: 'utf8' }).map((file) => `src/${file}`))
  .filter((file) => /\.(ts|html)$/.test(file))
  .map((file) => readFileSync(file, 'utf8'))
  .join('\n');

it('has 35 languages', () => {
  expect(LANGUAGES).toHaveLength(35);
});

it.each(Object.keys(en))('uses the text %s', (key) => {
  expect(sources).toMatch(new RegExp(`['"]${key}['"]|__MSG_${key}__`));
});

describe.each(LANGUAGES)('%s', (language) => {
  const texts = messagesOf(language);

  it('has a text for exactly the English keys', () => {
    expect(Object.keys(texts).sort()).toEqual(Object.keys(en).sort());
  });

  it('has no empty text', () => {
    const empty = Object.keys(texts).filter((key) => !texts[key]!.message.trim());
    expect(empty).toEqual([]);
  });

  it('has texts for the right-click menu that fit into it', () => {
    const long = Object.entries(texts)
      .filter(([key, { message }]) => key.startsWith('menu') && [...message].length > 60)
      .map(([key]) => key);
    expect(long).toEqual([]);
  });
});

// "npm run update-i18n" makes it a copy.
it('has the same German texts in both folders', () => {
  expect(messagesOf('de')).toEqual(messagesOf('de_DE'));
});
