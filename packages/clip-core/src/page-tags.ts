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

import OpenLocationCode from 'open-location-code-typescript';

// Links such as /tags/foo/, /tag/foo or /category/foo
const TAG_LINK = /(?:^|\/)(?:tags|tag|category|categories)\/([^/]+)\/?$/;

/** The tags a page declares about itself, without duplicates. */
export function extractPageTags(doc: Document): string[] {
  const tags = new Map<string, string>();
  const sources = [keywordTags, articleTags, linkTags, jsonLdTags];
  for (const found of sources.flatMap((read) => read(doc))) {
    const tag = cleanTag(found);
    const key = tag.toLowerCase();
    if (tag && !tags.has(key)) tags.set(key, tag);
  }
  return [...tags.values()];
}

// Keeps letters, combining marks and digits of every script, "_" and "-".
function cleanTag(tag: string): string {
  return (
    tag
      .trim()
      // Invisible formatting characters, such as the non-joiner in Persian words
      .replace(/\p{Cf}/gu, '')
      // One form, so that the same word is one tag
      .normalize('NFC')
      .replace(/[^\p{L}\p{M}\p{N}_-]/gu, '-')
      // Marks with nothing to sit on, as left over from an emoji
      .replace(/(?<![\p{L}\p{M}\p{N}])\p{M}+/gu, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '')
  );
}

// Also at the commas of Chinese, Japanese and Arabic.
function splitKeywords(keywords: string): string[] {
  return keywords.split(/[,、，،]/);
}

function keywordTags(doc: Document): string[] {
  const meta = doc.querySelector('meta[name="keywords"]');
  return splitKeywords(meta?.getAttribute('content') ?? '');
}

function articleTags(doc: Document): string[] {
  return Array.from(
    doc.querySelectorAll('meta[property="article:tag"]'),
    (meta) => meta.getAttribute('content') ?? '',
  );
}

function linkTags(doc: Document): string[] {
  return Array.from(doc.querySelectorAll('a[href]')).flatMap((link) => {
    const match = link.getAttribute('href')?.match(TAG_LINK);
    if (!match) return [];
    try {
      return [decodeURIComponent(match[1]!)];
    } catch {
      return []; // a stray "%" in the address
    }
  });
}

function jsonLdTags(doc: Document): string[] {
  return Array.from(doc.querySelectorAll('script[type="application/ld+json"]')).flatMap(
    (script) => {
      try {
        const keywords: unknown = JSON.parse(script.textContent ?? '')?.keywords;
        return [keywords]
          .flat()
          .filter((keyword) => typeof keyword === 'string')
          .flatMap(splitKeywords);
      } catch {
        return []; // malformed JSON-LD
      }
    },
  );
}

const NUMBER = String.raw`(-?\d+(?:\.\d+)?)`;
// Where each map site puts "latitude, longitude" in its address.
const MAP_SITES = [
  {
    isSite: ({ hostname, pathname }: URL) =>
      /^maps\.google\.(com?\.)?[a-z]+$/.test(hostname) ||
      (/^(www\.)?google\.(com?\.)?[a-z]+$/.test(hostname) && /^\/maps(\/|$)/.test(pathname)),
    place: new RegExp(`(?:@|map=)${NUMBER},${NUMBER}`),
  },
  {
    isSite: ({ hostname }: URL) => /^(www\.)?openstreetmap\.org$/.test(hostname),
    place: new RegExp(String.raw`map=[\d.]+/${NUMBER}/${NUMBER}`),
  },
  {
    isSite: ({ hostname }: URL) => hostname === 'wego.here.com',
    place: new RegExp(`map=${NUMBER},${NUMBER}`),
  },
];

/** The Open Location Code of the place a map address points at. */
export function geoTagFromUrl(url: string): string | undefined {
  let address: URL;
  try {
    address = new URL(url);
  } catch {
    return undefined;
  }
  const site = MAP_SITES.find((candidate) => candidate.isSite(address));
  const match = site && address.href.match(site.place);
  if (!match) return undefined;
  const latitude = Number(match[1]);
  const longitude = Number(match[2]);
  if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return undefined;
  return OpenLocationCode.encode(latitude, longitude);
}
