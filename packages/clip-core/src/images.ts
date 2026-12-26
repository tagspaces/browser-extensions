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

import { withoutLogin } from './logins';
import type { ClipOptions } from './types';

// Browsers load no more than this from one host. Further ones would only wait there.
const AT_A_TIME = 6;

interface Candidate {
  url: string;
  descriptor: string;
}

// As browsers read it: an address ends at white space, so it may contain commas.
function parseSrcset(srcset: string): Candidate[] {
  const pattern = /[\s,]*([^\s,](?:\S*[^\s,])?)(,*)/y;
  const candidates: Candidate[] = [];
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(srcset))) {
    let descriptor = '';
    if (!match[2]) {
      const end = srcset.indexOf(',', pattern.lastIndex);
      const next = end < 0 ? srcset.length : end;
      descriptor = srcset.slice(pattern.lastIndex, next).trim();
      pattern.lastIndex = next;
    }
    candidates.push({ url: match[1]!, descriptor });
  }
  return candidates;
}

export function absoluteSrcset(srcset: string, resolve: (address: string) => string): string {
  return parseSrcset(srcset)
    .map(({ url, descriptor }) => `${resolve(url)} ${descriptor}`.trim())
    .join(', ');
}

/** The largest of `src` and `srcset`. A width beats any pixel density. */
export function largestImageUrl(img: Element, baseUrl: string): string | null {
  const src = img.getAttribute('src');
  const candidates = [
    ...(src ? [{ url: src, descriptor: '1x' }] : []),
    ...parseSrcset(img.getAttribute('srcset') ?? ''),
  ];
  let best: { url: string; width: number; density: number } | null = null;
  for (const { url, descriptor } of candidates) {
    const address = imageAddress(url, baseUrl);
    if (!address) continue;
    const width = Number(/^(\d+)w/.exec(descriptor)?.[1] ?? 0);
    const density = Number(/^([\d.]+)x/.exec(descriptor)?.[1] ?? 1);
    if (!best || width > best.width || (width === best.width && density > best.density))
      best = { url: address, width, density };
  }
  return best?.url ?? null;
}

function imageAddress(url: string, baseUrl: string): string | null {
  try {
    const address = withoutLogin(new URL(url, baseUrl).href);
    return /^(https?:|ftp:|file:|data:image\/)/.test(address) ? address : null;
  } catch {
    return null;
  }
}

/**
 * Embeds images and video posters unless that is turned off, and then drops the
 * attributes that would make a browser load something other than `src`.
 */
export async function embedImages(
  doc: Document,
  options: ClipOptions,
  pageUrl: string,
): Promise<void> {
  const images = Array.from(doc.querySelectorAll('img'));
  if (options.embedImages !== false) {
    const posters = Array.from(doc.querySelectorAll('video[poster]'));
    // Addresses come from the page: only a local page may read local files.
    const loadable = pageUrl.startsWith('file:') ? /^(https?|file):/ : /^https?:/;
    const targets = [
      ...images.map((el) => ({ el, attribute: 'src', url: largestImageUrl(el, pageUrl) })),
      ...posters.map((el) => ({ el, attribute: 'poster', url: el.getAttribute('poster') })),
    ].flatMap(({ url, ...target }) => (url && loadable.test(url) ? [{ ...target, url }] : []));

    // Each line takes the next image when it is done with one, so that a server that
    // does not answer holds up only one of them.
    const waiting = targets.slice(0, options.maxInlineImages).values();
    const line = async () => {
      for (const { el, attribute, url } of waiting) {
        const data = await options.fetchImage(url).catch(() => null);
        if (!data?.startsWith('data:image/')) continue;
        el.setAttribute(attribute, data);
        el.removeAttribute('srcset');
      }
    };
    await Promise.all(Array.from({ length: AT_A_TIME }, line));
  }

  for (const img of images) {
    if (!img.getAttribute('src')) {
      const url = largestImageUrl(img, pageUrl);
      if (!url) continue;
      img.setAttribute('src', url);
    }
    for (const attribute of ['srcset', 'data-srcset', 'sizes', 'loading'])
      img.removeAttribute(attribute);
  }
}
