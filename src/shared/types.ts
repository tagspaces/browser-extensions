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

import type { ContentChoice, PageSource } from '@tagspaces/clip-core';

export type ClipAction =
  | 'html'
  | 'markdown'
  | 'complete'
  | 'screenshot'
  | 'fullScreenshot'
  | 'bookmark'
  | 'image'
  | 'linkBookmark'
  | 'download';

/** Where a save was started. */
export interface ClipSource {
  tabId: number;
  windowId: number;
  /** Whether that is a private window. Known also when the tab is gone. */
  incognito?: boolean;
  frameId?: number;
  targetUrl?: string;
  linkText?: string;
}

export interface CapturedPage extends PageSource {
  title: string;
  screenshot?: string;
}

/** A finished file outside the workspace. Its parts are Base64, each one complete. */
export interface CapturedFile {
  parts: string[];
  mime: string;
  extension: string;
}

export interface ClipRequest {
  action: ClipAction;
  source: ClipSource;
  /** The page the user saw. If the tab shows another one by now, nothing is saved. */
  url?: string;
  /** Content already held by the workspace. */
  captured?: { id: string; kind: 'page' | 'file' };
  content?: ContentChoice;
  title?: string;
  tags?: string[];
  /**
   * Saved without a preview, so nobody was told if the page has nothing to see in it. HTML
   * and Markdown fail with `noContent` then.
   */
  unseen?: boolean;
}

export type ClipErrorCode =
  | 'noAccess'
  | 'fileAccess'
  | 'restrictedPage'
  | 'tabChanged'
  | 'captureFailed'
  | 'convertFailed'
  | 'imageFailed'
  | 'localLink'
  | 'noContent'
  | 'noSpace'
  | 'pdfFailed'
  | 'saveFailed'
  | 'subfolderFailed'
  | 'tooLarge';

/** What only this program says, and not the browser. That is for the console. */
export class OwnError extends Error {}

export class ClipError extends OwnError {
  constructor(
    readonly code: ClipErrorCode,
    cause?: unknown,
    /** What the browser says about it, for the user. Made by `detailOf`. */
    readonly detail?: string,
  ) {
    super(code, { cause });
    this.name = 'ClipError';
  }
}

/** Why something could not be saved. `detail` is what the browser says, if it says anything. */
export interface Failure {
  error: ClipErrorCode;
  detail?: string;
}

export type JobResult =
  | { ok: true; fileName: string }
  | { ok: false; error: 'cancelled' }
  | ({ ok: false } & Failure);
