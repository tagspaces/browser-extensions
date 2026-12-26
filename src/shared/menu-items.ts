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

// The items of the right-click menu. The background builds the menu from them, and the
// settings page offers them.
export type MenuItemId =
  | 'page-html'
  | 'page-markdown'
  | 'page-complete'
  | 'page-screenshot'
  | 'page-full-screenshot'
  | 'page-bookmark'
  | 'selection-html'
  | 'selection-markdown'
  | 'image-save'
  | 'link-bookmark'
  | 'edit';

export interface MenuItem {
  id: MenuItemId;
  labelKey: string;
  /** What has to be clicked for it to appear. */
  contexts: string[];
}

// Also with a selection: on a Mac, a right click on a word selects it.
export const PAGE = ['page', 'frame', 'selection'];

/** In the order of the menu. The IDs are stored in the settings. */
export const MENU_ITEMS: readonly MenuItem[] = [
  { id: 'selection-html', labelKey: 'menuSelectionHtml', contexts: ['selection'] },
  { id: 'selection-markdown', labelKey: 'menuSelectionMarkdown', contexts: ['selection'] },
  { id: 'page-html', labelKey: 'menuPageHtml', contexts: PAGE },
  { id: 'page-markdown', labelKey: 'menuPageMarkdown', contexts: PAGE },
  { id: 'page-complete', labelKey: 'menuPageComplete', contexts: PAGE },
  { id: 'page-screenshot', labelKey: 'menuScreenshot', contexts: PAGE },
  { id: 'page-full-screenshot', labelKey: 'menuFullScreenshot', contexts: PAGE },
  { id: 'page-bookmark', labelKey: 'menuBookmark', contexts: PAGE },
  { id: 'image-save', labelKey: 'menuImage', contexts: ['image'] },
  { id: 'link-bookmark', labelKey: 'menuLink', contexts: ['link'] },
  { id: 'edit', labelKey: 'menuEdit', contexts: PAGE },
];
