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

import { withoutLogin } from './logins';

const FRONT_MATTER = /^---\n([\s\S]*?)\n---/;

/**
 * Puts YAML front matter at the top of the Markdown. Front matter that is
 * already there keeps its values and only gets the missing keys.
 */
export function injectFrontMatter(
  markdown: string,
  meta: { url: string; date: string; tags?: string[] },
): string {
  const existing = markdown.match(FRONT_MATTER);
  const yaml = existing?.[1];
  const added = Object.entries({ ...meta, url: withoutLogin(meta.url) })
    .filter(([key]) => yaml === undefined || !new RegExp(`^${key}:`, 'm').test(yaml))
    .map(([key, value]) => yamlEntry(key, value))
    .join('');
  if (!existing) return `---\n${added}---\n\n${markdown}`;
  return `---\n${yaml}\n${added}---${markdown.slice(existing[0].length)}`;
}

function yamlEntry(key: string, value: string | string[]): string {
  if (typeof value === 'string') return `${key}: ${yamlString(value)}\n`;
  if (!value.length) return '';
  return `${key}:\n${value.map((item) => `  - ${yamlString(item)}\n`).join('')}`;
}

function yamlString(text: string): string {
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}
