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

// Imports the package as the TagSpaces app would. Nothing runs this: `npm run typecheck`
// checks it, and all of the package with it, with the settings in tsconfig.app.json.
import { toMarkdown, type ClipOptions, type PageSource } from '@tagspaces/clip-core';

export const clip = (source: PageSource, options: ClipOptions): Promise<string> =>
  toMarkdown(source, options);
