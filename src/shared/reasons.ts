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

import { t } from './i18n';
import { OwnError, type ClipErrorCode, type Failure } from './types';

/** Why something could not be saved, in the user's language. */
export const REASONS: Record<ClipErrorCode, () => string> = {
  noAccess: () => t('errorNoAccess'),
  fileAccess: () => t('errorFileAccess'),
  restrictedPage: () => t('errorRestrictedPage'),
  tabChanged: () => t('errorTabChanged'),
  captureFailed: () => t('errorCaptureFailed'),
  convertFailed: () => t('errorConvertFailed'),
  imageFailed: () => t('errorImageFailed'),
  localLink: () => t('errorLocalLink'),
  noContent: () => t('noContentExtracted'),
  noSpace: () => t('errorNoSpace'),
  pdfFailed: () => t('errorPdfFailed'),
  saveFailed: () => t('errorSaveFailed'),
  subfolderFailed: () => t('errorSubfolderFailed'),
  tooLarge: () => t('errorTooLarge'),
};

/** The same with what the browser says about it, which nobody translates. */
export function reasonOf({ error, detail }: Failure): string {
  const text = REASONS[error]();
  return detail ? `${text} (${detail})` : text;
}

// In characters. The longest message known has 124: that the background was stopped, in Chrome.
const LONGEST = 150;

/** What an error of the browser says, as one short line without addresses and paths. */
export function detailOf(error: unknown): string | undefined {
  if (error instanceof OwnError) return undefined;
  const message = String((error as Error | undefined)?.message ?? '')
    .replace(/[\s\p{Cc}]+/gu, ' ')
    // A path can have spaces, so nobody knows where it ends.
    .replace(/\S*[/\\].*/, '…')
    .trim();
  const characters = [...message];
  if (characters.length <= LONGEST) return message || undefined;
  return `${characters.slice(0, LONGEST - 1).join('')}…`;
}

/** An error and what led to it, as text. The browser's list of errors shows no objects. */
export function withCauses(error: unknown): string {
  const cause = (error as Error | undefined)?.cause;
  return cause ? `${error}, because of ${withCauses(cause)}` : String(error);
}
