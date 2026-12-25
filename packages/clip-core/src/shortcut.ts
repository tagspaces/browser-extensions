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

/** The content of a .url bookmark file. */
export function toUrlShortcut({ url, screenshot }: { url: string; screenshot?: string }): string {
  // A line break in the address would add entries to the file.
  const comment = screenshot ? `COMMENT=${screenshot}\r\n` : '';
  return `[InternetShortcut]\r\nURL=${url.replace(/[\r\n]/g, '')}\r\n${comment}`;
}
