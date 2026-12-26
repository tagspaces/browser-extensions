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

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { browser } from 'wxt/browser';
import { fakeBrowser } from 'wxt/testing/fake-browser';
import { MENU_ITEMS } from '../src/shared/menu-items';
import { withDefaults } from '../src/shared/settings';
import { renderOptions } from '../src/ui/options-view';

// Typing, clicking and changes from elsewhere: e2e/options.spec.ts

beforeEach(() => {
  fakeBrowser.reset();
  document.body.innerHTML = '<main></main>';
  vi.spyOn(browser.i18n, 'getMessage').mockImplementation(((name: string) => name) as never);
  vi.spyOn(browser.runtime, 'getManifest').mockReturnValue({ version: '5.0.0' } as never);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const render = (stored: Record<string, unknown> = {}) =>
  renderOptions(document.querySelector('main')!, withDefaults(stored));
const find = (id: string) => document.getElementById(id) as HTMLInputElement;

describe('the note on PDF files', () => {
  it('is part of "always ask" in Firefox', () => {
    vi.stubEnv('BROWSER', 'firefox');
    render();
    const input = find('alwaysAskWhereToSave');
    const note = document.getElementById(input.getAttribute('aria-describedby')!)!;
    expect(note.textContent).toBe('optionsPdfNote');
    expect(note.closest('.setting')).toBe(input.closest('.setting'));
    expect(document.body.textContent!.split('optionsPdfNote')).toHaveLength(2);
  });

  it('stays linked beside the reason why a change could not be stored', async () => {
    vi.stubEnv('BROWSER', 'firefox');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(browser.storage.sync, 'set').mockRejectedValueOnce(new Error('Quota') as never);
    render();
    const input = find('alwaysAskWhereToSave');
    const described = () =>
      input.getAttribute('aria-describedby')!.split(' ').map((id) => document.getElementById(id)!.textContent);
    input.click();
    await vi.waitFor(() => expect(described()).toEqual(['optionsPdfNote', 'optionsSaveFailed']));
    input.click();
    await vi.waitFor(() => expect(described()).toEqual(['optionsPdfNote']));
  });

  it.each(['chrome', 'safari'])('is not there in %s', (name) => {
    vi.stubEnv('BROWSER', name);
    render();
    expect(document.body.textContent).not.toContain('optionsPdfNote');
    expect(find('alwaysAskWhereToSave').hasAttribute('aria-describedby')).toBe(false);
  });
});

it('offers every item of the menu, and shows those that no list names as visible', () => {
  render({ contextMenuHiddenItems: ['edit', 'from another version'] });
  const boxes = [...document.querySelectorAll<HTMLInputElement>('[name="contextMenuHiddenItems"]')];
  expect(boxes.map((box) => [box.value, box.labels![0]!.textContent, box.checked])).toEqual(
    MENU_ITEMS.map(({ id, labelKey }) => [id, labelKey, id !== 'edit']),
  );
});

it('gives every control an ID of its own', () => {
  render();
  const ids = Array.from(document.querySelectorAll('[id]'), ({ id }) => id);
  expect(new Set(ids).size).toBe(ids.length);
});
