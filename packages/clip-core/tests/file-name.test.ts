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

import { describe, expect, it } from 'vitest';
import { buildFileName, dropExtension, isSafeName, parseTags } from '../src/file-name';

const bytes = (text: string) => new TextEncoder().encode(text).length;
const html = (title: string, tags: string[] = []) =>
  buildFileName({ title, tags, extension: 'html' });

describe('parseTags', () => {
  it('splits on commas, trims and drops tags under 2 characters', () => {
    expect(parseTags('one,two, x ,three')).toEqual(['one', 'two', 'three']);
    expect(parseTags(' a, valid, x')).toEqual(['valid']);
    expect(parseTags('')).toEqual([]);
  });

  it('keeps a single ideograph, which is a whole word', () => {
    expect(parseTags('猫, a, 旅行, β')).toEqual(['猫', '旅行']);
  });
});

describe('buildFileName', () => {
  it('adds the tags in brackets before the extension', () => {
    expect(buildFileName({ title: 'My article', tags: ['a1', 'b2'], extension: 'md' })).toBe(
      'My article [a1 b2].md',
    );
    expect(html('My Article')).toBe('My Article.html');
  });

  it('keeps tags in other scripts, within the length limit', () => {
    expect(html('Trip', ['旅行', 'Ελλάδα'])).toBe('Trip [旅行 Ελλάδα].html');
    const many = html('Trip', Array.from({ length: 80 }, () => 'にほんご'));
    expect(bytes(many)).toBeLessThanOrEqual(240);
    expect(many).toMatch(/^Trip \[にほんご .*にほんご\]\.html$/);
  });

  it.each(['report.pdf', 'report.html', 'report.JPG', 'report.jpeg', 'report.mhtml', 'report.docx', 'report.md', 'report.php'])(
    'drops the known file type in "%s"',
    (title) => expect(html(title)).toBe('report.html'),
  );

  it.each([
    'Firefox 162.0', 'photo.v2', 'v1.2', 'IMG_2024.01.15', 'logo.min', 'example.com', 'Release 5.0', 'Node.js',
    'ASP.NET', 'Version 2.0 released', 'No. 5', 'Costs 3.50', 'a.html5', 'pdf', 'film.mp4',
    // Words, not endings
    'How to open .docx', 'What is .pdf', 'Icons as .png',
  ])('keeps all of "%s"', (title) => {
    expect(buildFileName({ title, tags: ['a1'], extension: 'png' })).toBe(`${title} [a1].png`);
  });

  it('drops only the last one, and never all there is', () => {
    expect(html('scan.pdf.jpg')).toBe('scan.pdf.html');
    expect(html('.pdf')).toBe('pdf.html');
  });

  it.each([
    ['film.mp4', 'mp4', 'film.mp4'],
    ['film.MP4', 'mp4', 'film.mp4'],
    ['song.v2.mp3', 'mp3', 'song.v2.mp3'],
    ['film.mp4.mp4', 'mp4', 'film.mp4.mp4'],
    ['film.ogv', 'mp4', 'film.ogv.mp4'],
    ['Notes on .mp4', 'mp4', 'Notes on .mp4.mp4'],
    ['Costs 3.', '', 'Costs 3.'],
  ])('has the extension only once ("%s" as "%s")', (title, extension, name) => {
    expect(buildFileName({ title, tags: [], extension })).toBe(name);
  });

  it('replaces characters that are invalid in file names', () => {
    expect(html('a/b:c?')).toBe('a-b-c-.html');
    expect(html('Article: A/B?C*D|E"F<G>H\\I%J')).toBe('Article- A-B-C-D-E-F-G-H-I-J.html');
    expect(html('Title', ['c/d', 'e:f'])).toBe('Title [c-d e-f].html');
  });

  it('cleans names that Chrome rejects', () => {
    expect(html('Line\nbreak\there')).toBe('Line break here.html');
    expect(html('Windows\r\nbreak')).toBe('Windows break.html');
    expect(html('Family \u{1F468}\u200D\u{1F469}')).toBe('Family \u{1F468}\u{1F469}.html');
    expect(html('..hidden')).toBe('hidden.html');
    expect(html('~draft')).toBe('draft.html');
    expect(html('  Padded Title . ')).toBe('Padded Title.html');
    expect(html(' \n ')).toBe('untitled.html');
  });

  it('cleans control and formatting characters in tags', () => {
    expect(html('Title', ['two\nlines', 'zero\u200Bwidth', '\u200E'])).toBe(
      'Title [two lines zerowidth].html',
    );
  });

  it.each(['\uFFFF', '\uFDD0', '\u{1FFFE}', '\uD800', '\uDC00'])(
    'removes %j, which Chrome rejects, from title and tags',
    (character) => {
      expect(html(`lone${character}x`, [`ta${character}g`])).toBe('lonex [tag].html');
    },
  );

  // macOS refuses these: characters that Unicode has no meaning for,
  it.each(['\u0378', '\u{1FFFD}', '\u{E0080}'])('removes %j, which is unassigned', (character) => {
    expect(html(`a${character}b`, [`c${character}d`])).toBe('ab [cd].html');
  });

  // and 32 marks or more on one letter, as in "Zalgo" text. A mark can count twice there.
  it('limits the marks on a letter in title and tags', () => {
    const marks = (count: number) => '\u0301\u0327'.repeat(count / 2);
    const longest = `a${marks(10)}`;
    expect(html(`${longest}b${longest}`, [longest])).toBe(`${longest}b${longest} [${longest}].html`);
    expect(html(`a${marks(40)}b`, [`a${marks(12)}`])).toBe(`${longest}b [${longest}].html`);
    // Characters that are removed don't part them.
    expect(html(`a${marks(10)}\u200d${marks(10)}b`)).toBe(`${longest}b.html`);
  });

  it.each([
    ['Vietnamese', 'Tiê\u0301ng Việt đẹp lắm'.normalize('NFD')],
    ['Thai', 'ที่นี่มีน้ำและปู่'],
    ['Hebrew with vowels and accents', 'בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים'],
    ['Hindi', 'राष्ट्रीय क्षत्रिय हूँ र्त्स्न्यें'],
    ['Tibetan', 'བསྒྲུབས་ ཧཱུྃ ཀྵྨླྺྻྂ'],
    ['Arabic with vowels', 'اللَّهُمَّ إِنِّي'],
    ['Burmese', 'မြန်မာကြွေးကြော်'],
  ])('leaves %s as it is', (_language, title) => {
    expect(html(title, [title])).toBe(`${title} [${title}].html`);
  });

  // Firefox refuses these. A French title has one in front of a colon.
  it('makes special spaces ordinary ones in title and tags', () => {
    expect(html('Prix\u00a0: 6\u202f€', ['a\u00a0b'])).toBe('Prix - 6 € [a b].html');
    const spaces = '\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u202f\u205f';
    for (const space of spaces)
      expect(html(`${space}a${space}b${space}`, [`c${space}d${space}`])).toBe('a b [c d].html');
    expect(html(spaces, [spaces])).toBe('untitled.html');
    // Firefox takes this one, which belongs to Chinese and Japanese text.
    expect(html('東京\u3000旅行')).toBe('東京\u3000旅行.html');
  });

  it('marks a title that only becomes reserved by shortening it', () => {
    expect(html(`CON${' '.repeat(300)}x`)).toBe('CON_.html');
  });

  it('stays within 240 bytes when marking a long reserved title', () => {
    const name = html(`CON.${'a'.repeat(300)}`);
    expect(bytes(name)).toBe(240);
    expect(name.startsWith('CON_.aaa')).toBe(true);
  });

  it('marks names reserved by Windows', () => {
    expect(html('CON')).toBe('CON_.html');
    expect(html('lpt1')).toBe('lpt1_.html');
    expect(html('clock$')).toBe('clock$_.html');
    expect(html('CLOCK$')).toBe('CLOCK$_.html');
    expect(html('nul.backup copy')).toBe('nul_.backup copy.html');
    expect(html('Console')).toBe('Console.html');
  });

  it('shortens a long title first and keeps tags and extension', () => {
    const name = buildFileName({ title: '日'.repeat(200), tags: ['keep'], extension: 'mhtml' });
    expect(bytes(name)).toBeLessThanOrEqual(240);
    expect(name.endsWith(' [keep].mhtml')).toBe(true);
    expect(name).toMatch(/^日+ \[/);
  });

  it('cuts between whole characters', () => {
    const name = html('\u{1F600}'.repeat(100));
    expect(name).toBe(`${'\u{1F600}'.repeat(58)}.html`);
  });

  it('drops tags from the end once the title is down to 40 bytes', () => {
    const many = html(
      'Short title',
      Array.from({ length: 80 }, (_, i) => `tag-number-${i}`),
    );
    expect(bytes(many)).toBeLessThanOrEqual(240);
    expect(many).toMatch(/^Short title \[tag-number-0 .*\]\.html$/);

    const long = html(
      'x'.repeat(100),
      Array.from({ length: 80 }, (_, i) => `tag-number-${i}`),
    );
    expect(bytes(long)).toBeLessThanOrEqual(240);
    expect(long.startsWith(`${'x'.repeat(40)} [tag-number-0 `)).toBe(true);
  });
});

it('dropExtension leaves nothing of a name that is only an ending', () => {
  expect(['photo.png', '.png', 'photo.v2'].map(dropExtension)).toEqual(['photo', '', 'photo.v2']);
});

describe('isSafeName', () => {
  it.each([
    'Clips', 'My clips', 'v1.2', 'CONSOLE', '記事', 'Αποκόμματα 😀', 'a~b', 'lnk', 'local', 'x.locale',
    'url', 'x.urls', 'x.url.d', 'desktop',
    '{a}', 'my desktop.ini', 'x'.repeat(240), 'é'.repeat(120),
  ])('accepts %j', (name) => {
    expect(isSafeName(name)).toBe(true);
  });

  it.each([
    '', '.', '..', '.hidden', '~x', ' x', 'x ', 'x.', 'a/b', 'a\\b', 'a:b', 'a%b', 'a\tb', 'a\u200db',
    'a\ud800', 'a\uffff', 'CON', 'com1.txt',
    'a~', 'x.lnk', 'X.LNK', 'x.local', 'x.Local', 'x.{20D04FE0-3AEA-1069-A2D8-08002B30309D}',
    'Clips.url', 'x.URL', 'x.scf', 'x.Scf', 'x.desktop', 'x.DESKTOP', 'a\u00a0b', 'a\u2009b',
    'desktop.ini', 'Desktop.INI', 'thumbs.db', 'Thumbs.db', 'x'.repeat(241), 'é'.repeat(121),
  ])('rejects %j', (name) => {
    expect(isSafeName(name)).toBe(false);
  });
});
