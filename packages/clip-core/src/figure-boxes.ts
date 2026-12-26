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
import { leadsElsewhere, textOf } from './surroundings';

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
    if (hasTeasers(box)) continue;
    figures.forEach((figure) => figure!.append(box.ownerDocument.createElement('p')));
  }
}

/**
 * Whether there are links to other pages beside the images, as in teasers. One of the figures
 * can have a link to its source. A link without text is laid over all of a teaser.
 */
function hasTeasers(box: Element): boolean {
  const links = Array.from(box.querySelectorAll('a[href]')).filter(leadsElsewhere);
  const linked = new Set(links.map((link) => link.closest('figure')));
  return linked.size > 1 || links.some((link) => !textOf(link));
}
