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

/** A page as text. Nothing here depends on a live, rendered page. */
export interface PageSource {
  html: string;
  url: string;
  /** What relative addresses start from. Without it: the page's <base href>, else `url`. */
  baseUrl?: string;
  /** The page's title. Left out, it is read from the <title> in `html`. */
  title?: string;
  /** The HTML of what the user selected. */
  selectionHtml?: string;
  /** What relative addresses in the selection start from, if it is from a frame. */
  selectionBaseUrl?: string;
  /**
   * The `dir` and the `lang` that apply where that was selected, empty if there are none.
   * Without them: those of the page.
   */
  selectionDir?: string;
  selectionLang?: string;
}

/** `auto` is the selection if there is one, else the article, else the full page. */
export type ContentChoice = 'auto' | 'simplified' | 'full' | 'selection';

export interface ClipOptions {
  /** Returns a `data:` URL for an image, or null if it cannot be loaded. */
  fetchImage: (url: string) => Promise<string | null>;
  content?: ContentChoice;
  /** On unless set to false. */
  embedImages?: boolean;
  /** No limit by default. */
  maxInlineImages?: number;
  /** Keep the page's title and <style> blocks. */
  keepHead?: boolean;
  /** Also remove style attributes. */
  stripStyles?: boolean;
  /** Keep images and drawings inside the page width, and icons without a max width to 100px. */
  fitImages?: boolean;
  /** Start Markdown with the address, time and tags. Off by default. */
  frontMatter?: boolean;
  tags?: string[];
  createdWith: string;
  /** ISO timestamp. */
  clippedAt: string;
  /** A `data:` URL. */
  screenshot?: string;
  /** Fail with a `NoContentError` if there would be nothing to see. Off by default. */
  mustHaveContent?: boolean;
}

/** The page has nothing to see in it, or only where it can't be read, as in a frame. */
export class NoContentError extends Error {}

export interface PageInspection {
  readable: boolean;
  title: string;
  tags: string[];
  geoTag?: string;
}
