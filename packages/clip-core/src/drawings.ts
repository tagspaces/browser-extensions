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


// Pages draw charts as inline SVG, and icons too. As the page is only known as text,
// nothing here knows how large something is on the screen.

/** From this size on, in CSS pixels, an SVG is a drawing and not an icon. */
const MIN_SIZE = 150;
const DIRECTIONS = ['width', 'height'] as const;

/** The SVGs that show something, such as a chart, without icons and what is hidden. */
export function drawingsIn(root: ParentNode): SVGSVGElement[] {
  return Array.from(root.querySelectorAll('svg')).filter(isDrawing);
}

export function isHidden(element: Element): boolean {
  return !!element.closest('[hidden], [aria-hidden="true"]') || !isDisplayed(element);
}

function isDrawing(svg: SVGSVGElement): boolean {
  return (
    isLarge(svg) &&
    !svg.parentElement?.closest('svg') && // else a part of that one
    !svg.closest('button, nav') &&
    !isHidden(svg)
  );
}

function isLarge(svg: SVGSVGElement): boolean {
  const sizes = DIRECTIONS.map((name) => pixels(svg, name));
  if (sizes.some((size) => size !== undefined)) return sizes.some((size) => size! >= MIN_SIZE);
  // Sized like a letter of the text around it
  if (DIRECTIONS.some((name) => /\d\s*(r?em|ex|ch)\s*$/i.test(ownSize(svg, name)))) return false;
  const box = viewBox(svg);
  if (!box || box.width < MIN_SIZE || box.height < MIN_SIZE) return false;
  return !!svg.closest('figure') || hasText(svg);
}

function hasText(svg: SVGSVGElement): boolean {
  return Array.from(svg.querySelectorAll('text')).some(
    (text) => text.textContent!.trim() && !text.closest('defs, symbol') && isDisplayed(text),
  );
}

function isDisplayed(element: Element): boolean {
  for (let each: Element | null = element; each; each = each.parentElement) {
    const { style } = each as HTMLElement | SVGElement;
    if (style?.display === 'none' || style?.visibility === 'hidden') return false;
  }
  return true;
}

/** The size in the style if it is one in pixels, else the attribute. */
function pixels(svg: SVGSVGElement, name: (typeof DIRECTIONS)[number]): number | undefined {
  for (const size of [svg.style[name], svg.getAttribute(name)]) {
    const [, number] = /^\s*(\d+\.?\d*|\.\d+)(?:px)?\s*$/i.exec(size ?? '') ?? [];
    if (number) return Number(number);
  }
  return undefined;
}

function ownSize(svg: SVGSVGElement, name: (typeof DIRECTIONS)[number]): string {
  return svg.style[name] || (svg.getAttribute(name) ?? '');
}

function viewBox(svg: SVGSVGElement): { width: number; height: number } | null {
  const numbers = (svg.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const [, , width = 0, height = 0] = numbers;
  return numbers.length === 4 && width > 0 && height > 0 ? { width, height } : null;
}

/** What the drawing shows, in the words of the page. */
export function descriptionOf(svg: SVGSVGElement): string {
  const title = Array.from(svg.children).find((child) => child.localName === 'title');
  return svg.getAttribute('aria-label')?.trim() || title?.textContent!.trim() || '';
}

/** A drawing as the `data:` URL of an SVG file. */
export function drawingAsImage(svg: SVGSVGElement): string {
  const file = svg.cloneNode(true) as SVGSVGElement;
  const size = intrinsicSize(svg);
  for (const name of DIRECTIONS) {
    file.setAttribute(name, String(size[name]));
    // These would count more. That this rewrites the attribute does no harm in XML.
    for (const property of [name, `min-${name}`, `max-${name}`])
      file.style.removeProperty(property);
  }
  if (!file.getAttribute('style')) file.removeAttribute('style');
  const xml = new XMLSerializer()
    .serializeToString(file)
    // Characters that HTML can have and XML can't
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '');
  return `data:image/svg+xml;base64,${toBase64(xml)}`;
}

function intrinsicSize(svg: SVGSVGElement): { width: number; height: number } {
  const box = viewBox(svg);
  const width = pixels(svg, 'width') || undefined;
  const height = pixels(svg, 'height') || undefined;
  if (!box) return { width: width ?? 300, height: height ?? 150 }; // as browsers do
  if (width) return { width, height: height ?? (width * box.height) / box.width };
  if (height) return { width: (height * box.width) / box.height, height };
  return box;
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  // In pieces: a call takes only so many arguments.
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}
