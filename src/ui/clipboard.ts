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

// Copying what the preview shows.
import type { ShownContent } from './clipper-state';

/**
 * Puts it on the clipboard, as formatted text with a plain one for editors that know no other.
 * Browsers allow that without a permission, but only right in a click. Fails if they refuse.
 */
export async function writeToClipboard({ text, html }: ShownContent): Promise<void> {
  const parts: Record<string, string> = { 'text/plain': text };
  if (html !== undefined) parts['text/html'] = html;
  // Not as text: Chrome 116 only takes blobs.
  const blobs = Object.entries(parts).map(([type, part]) => [type, new Blob([part], { type })]);
  await navigator.clipboard.write([new ClipboardItem(Object.fromEntries(blobs))]);
}
