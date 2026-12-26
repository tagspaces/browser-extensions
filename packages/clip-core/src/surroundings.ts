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


import { isHidden } from './drawings';

// What a page has around its article: menus, advertising and links to other articles.

/** From this length on, a paragraph is text of an article and not a caption or a label. */
export const LONG = 80;

/** The title of another article, as a selector. */
export const LINKED_HEADING =
  ':is(h1, h2, h3, h4, h5, h6) a[href], a[href] :is(h1, h2, h3, h4, h5, h6)';

const BESIDES =
  'nav, aside, footer, header, form, dialog, [role="navigation"], [role="complementary"], ' +
  '[role="contentinfo"], [role="banner"], [role="dialog"]';

/** Words that pages use in classes and IDs for what does not belong to the article. */
const OTHER = new RegExp(
  '^(ads?((banner|block|box|bygoogle|container|sense|slot|space|unit|wrapper)s?)?\\d*|' +
    'advert\\w*|aside|authors?|banner|bios?|breadcrumbs?|byline|cards?|comments?|community|' +
    'consent|cookies?|cta|disqus|footer|gdpr|menu|modal|nav|newsletters?|outbrain|overlay|' +
    'partners?|popular|popup|promo\\w*|recirc\\w*|recommend\\w*|related|replies|share|sidebar|' +
    'signup|social|sponsor\\w*|subscri\\w*|taboola|teasers?|trending|widgets?)$',
);

/** Whether a figure or an image is part of the text, and no link to something else. */
export function isContent(figure: Element): boolean {
  if (figure.closest(BESIDES) || isHidden(figure)) return false;
  // Such as one to share or print the page
  if (figure.localName === 'img' && isInControl(figure)) return false;
  const links = [figure.closest('a[href]'), ...figure.querySelectorAll('a[href]')];
  return !links.some((link) => link?.querySelector('img, svg') && leadsElsewhere(link));
}

function isInControl(image: Element): boolean {
  const link = image.closest('a');
  return !!link && /^\s*(#|javascript:|$)/i.test(link.getAttribute('href') ?? '');
}

// An image can be a link to a larger one.
export function leadsElsewhere(link: Element): boolean {
  return !/^\s*#|\.(avif|gif|jpe?g|png|svg|webp)([?#]|$)/i.test(link.getAttribute('href')!);
}

/**
 * Whether the classes or the ID of an element say that it isn't part of an article.
 * The words in `harmless` say nothing about it.
 */
export function isNamedOther(el: Element, harmless?: Set<string>): boolean {
  return `${el.getAttribute('class') ?? ''} ${el.id}`.split(/\s+/).some((name) => {
    const words = wordsOf(name);
    // Such as "content-and-sidebar", which is around both
    if (words.some((word) => /^(and|has|no|with)$/.test(word))) return false;
    return words.some((word) => OTHER.test(word) && !harmless?.has(word));
  });
}

function wordsOf(name: string): string[] {
  return name.replace(/([a-z])([A-Z])/g, '$1-$2').toLowerCase().split(/[^a-z\d]+/);
}

export function textOf(el: Element): string {
  return el.textContent!.replace(/\s+/g, ' ').trim();
}
