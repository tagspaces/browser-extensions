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

// The same inside of other text, where an address is in quotes or ends at white space.
const START = `(?:${WEB})?[/\\\\]{2,}`;
const LOGINS = new RegExp(
  `("${START})[^\\s"/\\\\?#]+@|('${START})[^\\s'/\\\\?#]+@|` +
    `((?:^|[\\s(,])${START})[^\\s"'()/\\\\?#]+@`,
  'gi',
);

/** Attributes that sanitizing keeps and that hold one address. */
const ADDRESSES = /^((xlink:)?href|src|action|background|cite|poster)$/;
/** Those with several ones, or with an address among other things. */
const MIXED = /^(data-.*|srcset|style|fill|stroke|filter|mask|clip-path|marker-.*)$/;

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

/** Takes the logins out of all addresses in the content, but not out of its text. */
export function removeLogins(root: ParentNode): void {
  for (const el of root.querySelectorAll('*')) {
    for (const attribute of el.attributes) {
      const { name, value } = attribute;
      if (!value.includes('@')) continue;
      if (ADDRESSES.test(name)) attribute.value = withoutLogin(value);
      else if (MIXED.test(name)) attribute.value = withoutLogins(value);
    }
    if (el.localName === 'style') {
      const styles = el.textContent!;
      const cleaned = withoutLogins(styles);
      if (cleaned !== styles) el.textContent = cleaned;
    }
    // Its content is no part of the document, but of the file.
    if (el.localName === 'template') removeLogins((el as HTMLTemplateElement).content);
  }
}

function withoutLogins(text: string): string {
  return text.replace(LOGINS, '$1$2$3');
}
