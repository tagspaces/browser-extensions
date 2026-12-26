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

import { writeFileSync } from 'node:fs';
import { chromium, type LaunchOptions } from '@playwright/test';
import danish from '../_locales/da_DK/messages.json' with { type: 'json' };
import { expect, openBrowser, test } from './fixture';

/**
 * Options for a browser in another language. It takes the language of the system, which
 * Playwright's `locale` does not change. macOS reads it from two arguments, one of which
 * Playwright takes for a page to open, as does the browser if there is a page already.
 */
function inLanguage(language: string, script: string): LaunchOptions {
  if (process.platform !== 'darwin')
    return { env: { ...process.env, LANGUAGE: language, LC_ALL: `${language}.UTF-8` } };
  writeFileSync(
    script,
    `#!/bin/bash
for arg; do shift; [ "$arg" = about:blank ] || set -- "$@" "$arg"; done
exec "${chromium.executablePath()}" "$@" -AppleLanguages "(${language})"
`,
    { mode: 0o755 },
  );
  return { channel: undefined, executablePath: script };
}

test('a Danish browser shows Danish texts', async () => {
  const context = await openBrowser('', 1, inLanguage('da', test.info().outputPath('browser.sh')));
  try {
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    const page = await context.newPage();
    await page.goto(new URL('/options.html', worker.url()).href);
    await expect(page.locator('h1')).toHaveText(danish.optionsTitle.message);
    await expect(page.locator('html')).toHaveAttribute('lang', 'da');
  } finally {
    await context.close();
  }
});
