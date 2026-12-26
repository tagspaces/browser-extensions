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

// User names and passwords in web addresses, as in http://name:password@host/. They must not
// get into a file. Only the login is cut out: parsing would also change how the rest is written.

const WEB = '(?:https?|ftp):';

// As browsers read an address: slashes in both directions, and the last @ in front of the path
// counts. Without a protocol, it has that of the page.
const LOGIN = new RegExp(`^([\\s\\p{Cc}]*(?:${WEB}[/\\\\]*|[/\\\\]{2,}))[^/\\\\?#]+@`, 'iu');

// The same in attributes and styles, which can have anything in them. All of it may be one
// address, whose login can have any character.
const other = (than: string) => `(?:(?!mailto:)[^${than}/\\\\?#])`;
const WHOLE = new RegExp(
  `^([\\s\\p{Cc}]*${WEB}(?:(?:\\\\*/)+|\\\\*))(${other('')}+)@`,
  'iu',
);

// Or there are addresses in it. In JSON, a slash can have a \ in front. Without a protocol, it
// has to begin where an address can: there is also // in paths and in the data of fonts.
const START =
  `((?:(?<![a-z0-9])${WEB}(?:\\\\*/)+|` + `(?<=^|[\\s"'(,;=[|>])(?://|\\\\/\\\\/)))`;
// After a ' or a bracket, the next one ends the address, but not if it is in the password.
const closedBy = (end: string) =>
  `(${other(`\\s"${end}:`)}*:(?!\\d+${end})${other('\\s"')}*|${other('\\s"\'()')}+)@`;
const INSIDE = [
  `(?<=')${START}${closedBy("'")}`,
  `(?<=\\()${START}${closedBy('\\)')}`,
  `(?<!['(])${START}(${other('\\s"')}+)@`,
].map((pattern) => new RegExp(pattern, 'gi'));

/** Attributes that sanitizing keeps and that hold one address. */
const ADDRESSES = /^((xlink:)?href|src|action|background|cite|poster|usemap)$/;
/** Those with several ones, or with an address among other things. */
const MIXED = /^(data-.*|aria-.*|srcset|style|fill|stroke|filter|mask|clip-path|marker-.*)$/;

/** An address without the user name and password in it. Any other one stays as it is. */
export function withoutLogin(address: string): string {
  // Most have none, and one with data: can be very long.
  if (!address.includes('@')) return address;
  // Browsers ignore these, wherever they are.
  const read = address.replace(/[\t\n\r]/g, '');
  return LOGIN.test(read) ? read.replace(LOGIN, '$1') : address;
}

/** The same for a title, which is an address if the page has none. Other text stays. */
export function titleWithoutLogin(title: string): string {
  return /\s/.test(title.trim()) ? title : withoutLogin(title);
}

/**
 * Takes the logins out of all addresses in the content, but not out of its text. The title
 * counts as an address if it is one. `protocol` is that of the page.
 */
export function removeLogins(root: ParentNode, protocol: string): void {
  // Such as "http:page@2x.html" on a page with http:
  const isRelative = new RegExp(`^\\s*${protocol}[^/\\\\?#:]*@`, 'i');
  for (const el of root.querySelectorAll('*')) {
    for (const attribute of el.attributes) {
      const { name, value } = attribute;
      if (!value.includes('@') || isRelative.test(value)) continue;
      if (ADDRESSES.test(name)) attribute.value = withoutLogin(value);
      else if (MIXED.test(name)) attribute.value = withoutLogins(value);
    }
    if (el.localName === 'style') replaceText(el, withoutLogins);
    if (el.localName === 'title' && !el.closest('svg')) replaceText(el, titleWithoutLogin);
    // Its content is no part of the document, but of the file.
    if (el.localName === 'template') removeLogins((el as HTMLTemplateElement).content, protocol);
  }
}

function replaceText(el: Element, clean: (text: string) => string): void {
  const text = el.textContent!;
  const cleaned = clean(text);
  if (cleaned !== text) el.textContent = cleaned;
}

function withoutLogins(text: string): string {
  // Browsers ignore these in a protocol as well.
  const read = text.replace(/^[^:/]*:/, (protocol) => protocol.replace(/[\t\n\r]/g, ''));
  const rest = WHOLE.test(read) ? read.replace(WHOLE, cutLogin) : text;
  // `read` only counts if that was one.
  return INSIDE.reduce((result, one) => result.replace(one, cutLogin), rest === read ? text : rest);
}

function cutLogin(match: string, start: string, found: string): string {
  // Only the first of two can be one, as in "http://name@host,mail@host".
  const login = [found, found.split('@')[0]!].find((part) => isLogin(part, start));
  return login === undefined ? match : start + match.slice(start.length + login.length + 1);
}

/** Whether what stands between the slashes and an @ is a login, and not a host and more text. */
function isLogin(text: string, start: string): boolean {
  // An XPath, as in "//div[@id]"
  if (!start.includes(':') && text.includes('[')) return false;
  // A name and a password, but no host with a port and more after that
  if (/^[^\s:]*:(?!\d+\s)/.test(text)) return true;
  return !/[,;|<\s]/.test(text);
}
