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

import { browser } from 'wxt/browser';

// WXT's types only know the predefined names here, as _locales is outside `public`.
const getMessage = (name: string) =>
  (browser.i18n.getMessage as (name: string) => string)(name);

/** The text for a key. A missing text shows as its key, so that it gets noticed. */
export function t(key: string): string {
  return getMessage(key) || key;
}

export function translatePage(root: Document): void {
  for (const element of root.querySelectorAll<HTMLElement>('[data-i18n]')) {
    element.textContent = t(element.dataset.i18n!);
  }
  for (const element of root.querySelectorAll<HTMLElement>('[data-i18n-title]')) {
    element.title = t(element.dataset.i18nTitle!);
  }
  root.documentElement.dir = getMessage('@@bidi_dir');
  // As a language tag: pt-BR for pt_BR
  root.documentElement.lang = getMessage('@@ui_locale').replaceAll('_', '-');
}
