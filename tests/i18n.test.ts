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
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import en from '../_locales/en/messages.json';
import { t, translatePage } from '../src/shared/i18n';
import { SETTINGS } from '../src/shared/settings';

const KEY_USES = /(?:\bt\(\s*|\blabelKey:\s*|\bdata-i18n(?:-title)?=)(['"])([\w@]+)\1/g;

const keysIn = (text: string) => [...text.matchAll(KEY_USES)].map((match) => match[2]!);

function keysUsedInSource(): string[] {
  const src = path.resolve('src');
  return readdirSync(src, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.(ts|html)$/.test(file))
    .flatMap((file) => keysIn(readFileSync(path.join(src, file), 'utf8')));
}

// The fake browser has no translations of its own.
function useMessages(messages: Record<string, string>) {
  vi.spyOn(fakeBrowser.i18n, 'getMessage').mockImplementation(
    (name: string) => messages[name] ?? '',
  );
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe('English texts', () => {
  it('are found in calls, attributes and setting definitions', () => {
    const sample = `t('a') <p data-i18n="b" data-i18n-title="c"></p> { labelKey: 'd' } format('e')`;
    expect(keysIn(sample)).toEqual(['a', 'b', 'c', 'd']);
  });

  it('exist for every key used in the source', () => {
    const used = keysUsedInSource();
    expect(used).toEqual(expect.arrayContaining(SETTINGS.map((s) => s.labelKey)));
    for (const key of used) expect(en).toHaveProperty(key);
  });
});

describe('t', () => {
  it('gives the text of a key', () => {
    useMessages({ appName: 'Web Clipper' });
    expect(t('appName')).toBe('Web Clipper');
  });

  it('gives the key when the text is missing', () => {
    useMessages({});
    expect(t('noSuchText')).toBe('noSuchText');
  });
});

describe('translatePage', () => {
  it('fills texts, tooltips, the text direction and the language', () => {
    const browserHas = { '@@bidi_dir': 'rtl', '@@ui_locale': 'pt_BR' };
    useMessages({ hello: '<b>Hello</b>', tip: 'A tip', ...browserHas });
    const page = document.implementation.createHTMLDocument();
    page.body.innerHTML = '<p data-i18n="hello">x</p><button data-i18n-title="tip">Go</button>';

    translatePage(page);

    expect(page.querySelector('p')!.textContent).toBe('<b>Hello</b>');
    expect(page.querySelector('b')).toBeNull();
    expect(page.querySelector('button')!.title).toBe('A tip');
    expect(page.querySelector('button')!.textContent).toBe('Go');
    expect(page.documentElement.dir).toBe('rtl');
    expect(page.documentElement.lang).toBe('pt-BR');
  });
});
