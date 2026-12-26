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


import type { PageImage } from './page-images';
import { leadsElsewhere, LINKED_HEADING, textOf } from './surroundings';

// Readability removes what has more than two images per paragraph, as it is often a list of
// links. That also happens to a row of figures.

/**
 * Adds empty paragraphs to elements that hold only figures of the article, so that they are
 * kept. For a copy of the page: Readability removes empty paragraphs at the end.
 */
export function keepFigureBoxes(images: PageImage[]): void {
  const boxes = new Map<Element, PageImage[]>();
  for (const image of images) {
    // The largest one without text. A smaller one could be kept with other things beside it.
    const box = image.holders[image.holders.length - 1];
    if (!box) continue;
    if (!boxes.has(box)) boxes.set(box, []);
    boxes.get(box)!.push(image);
  }
  for (const [box, inside] of boxes) {
    if (inside.length < 2 || box.closest('figure')) continue;
    const figures = inside.map(({ element }) => element.closest('figure'));
    if (!inside.every((image, i) => image.isOfArticle && figures[i])) continue;
    if ([...new Set(figures)].some((figure) => isTeaser(figure!))) continue;
    figures.forEach((figure) => figure!.append(box.ownerDocument.createElement('p')));
  }
}

/** Whether the caption has the title of another article. A link to a source comes at its end. */
function isTeaser(figure: Element): boolean {
  if (figure.querySelector(LINKED_HEADING)) return true;
  const text = textOf(figure);
  return Array.from(figure.querySelectorAll('a[href]')).some(
    (link) => leadsElsewhere(link) && textOf(link) && text.startsWith(textOf(link)),
  );
}
