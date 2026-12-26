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

// The controls of the settings page, one for each kind of setting.
import { t } from '../shared/i18n';
import { normalizeSubfolder, type SettingDefinition, type Settings } from '../shared/settings';

type Value = Settings[keyof Settings];

/** What the user operates to change one setting. */
interface Control {
  /** With their label */
  elements: HTMLElement[];
  /**
   * What reports a `change`, each for itself: one field, a group of which only one can be
   * chosen, or every box of a list.
   */
  parts: HTMLElement[];
  /**
   * What the user chose in one of the parts: the new value, or how the stored one changes.
   * Nothing if it can't be stored, for the reason in `invalid`.
   */
  read(part: HTMLElement): Value | ((stored: Value) => Value) | undefined;
  invalid?: string;
  show(value: Value): void;
  /** Something read is stored now, as this value. `isLatest`: nothing was read after it. */
  accept?(value: Value, isLatest: boolean): void;
  /** The user has only gone back to what stands for the stored value. */
  isUnchanged?(): boolean;
  /** The user is typing, or something typed is not stored yet: nothing may replace it. */
  isEditing?(): boolean;
}

export const CONTROLS: Record<
  SettingDefinition['control'],
  (definition: SettingDefinition) => Control
> = { checkbox, select, range, text, choice, checklist };

function checkbox(definition: SettingDefinition): Control {
  const input = document.createElement('input');
  input.type = 'checkbox';
  const label = labelFor(input, definition);
  return {
    elements: [input, label],
    parts: [input],
    read: () => input.checked,
    show: (value) => {
      input.checked = value as boolean;
    },
  };
}

/** The only text there is: a folder. */
function text(definition: SettingDefinition): Control {
  const input = document.createElement('input');
  Object.assign(input, { type: 'text', autocomplete: 'off', spellcheck: false, dir: 'auto' });
  const label = labelFor(input, definition);
  /** The text that stands for the stored value, and the one that was last read. */
  let shown = '';
  let lastRead: string | undefined;
  /** The user finished with Enter and has not typed since. */
  let entered = false;
  /** Not when the page loses the focus: the field keeps it for when the user comes back. */
  const isLeft = () => entered || document.activeElement !== input;
  const show = (value: Value) => {
    // Not without need: that moves the cursor.
    if (input.value !== value) input.value = value as string;
    shown = input.value;
    entered = false;
  };
  const report = () => input.dispatchEvent(new Event('change'));
  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    entered = true;
    // The browser only reports a text that is new. This one could not be stored, or was
    // reported when the page lost the focus, or was never changed.
    if (input.value === lastRead || input.value === shown) report();
  });
  input.addEventListener('input', () => {
    entered = false;
  });
  // Closing the page does not count as leaving the field. Firefox stores nothing any more
  // at `pagehide`, and not every way of closing comes with a `beforeunload`.
  for (const event of ['beforeunload', 'pagehide'])
    window.addEventListener(event, () => {
      if (input.value !== lastRead && input.value !== shown) report();
    });
  return {
    elements: [label, input],
    parts: [input],
    read: () => {
      lastRead = input.value;
      const folder = normalizeSubfolder(input.value);
      return folder.ok ? folder.value : undefined;
    },
    invalid: t('optionsSubfolderInvalid'),
    show,
    accept: (value, isLatest) => {
      if (!isLatest) shown = value as string;
      else if (input.value === lastRead && isLeft()) show(value);
      // The user may go on typing, and come back to this.
      else shown = lastRead!;
    },
    isUnchanged: () => input.value === shown,
    isEditing: () => !isLeft() || input.value !== shown,
  };
}

function choice(definition: SettingDefinition): Control {
  const inputs = definition.choices!.map(({ labelKey }, index) =>
    option('radio', definition.key, String(index === 1), labelKey),
  );
  const group = groupOf(inputs, definition);
  return {
    elements: [group],
    parts: [group],
    read: () => inputs[1]!.checked,
    show: (value) => {
      inputs[value ? 1 : 0]!.checked = true;
    },
  };
}

function checklist(definition: SettingDefinition): Control {
  const inputs = definition.items!.map(({ id, labelKey }) =>
    option('checkbox', definition.key, id, labelKey),
  );
  return {
    elements: [groupOf(inputs, definition)],
    parts: inputs,
    read: (part) => {
      const { value: id, checked } = part as HTMLInputElement;
      // The others stay as they are, also those that only another version knows.
      return (stored) => {
        const others = (stored as string[]).filter((each) => each !== id);
        return checked ? others : [...others, id];
      };
    },
    show: (value) => {
      for (const input of inputs) input.checked = !(value as string[]).includes(input.value);
    },
  };
}

function select(definition: SettingDefinition): Control {
  const input = document.createElement('select');
  for (const [value, name] of Object.entries(definition.options!)) input.add(new Option(name, value));
  const label = labelFor(input, definition);
  return {
    elements: [label, input],
    parts: [input],
    read: () => input.value as Settings['screenshotFormat'],
    show: (value) => {
      input.value = value as string;
    },
  };
}

function range(definition: SettingDefinition): Control {
  const input = document.createElement('input');
  Object.assign(input, { type: 'range', ...definition.range });
  const label = labelFor(input, definition);
  const output = document.createElement('output');
  // Screen readers have it from the slider.
  output.ariaHidden = 'true';
  const showNumber = () => {
    input.ariaValueText = output.textContent = `${input.value}%`;
  };
  input.addEventListener('input', showNumber);
  return {
    elements: [label, input, output],
    parts: [input],
    read: () => Number(input.value),
    show: (value) => {
      input.value = String(value);
      showNumber();
    },
  };
}

/** One of several inputs for the same setting. Its label is around it. */
function option(type: string, name: string, value: string, labelKey: string): HTMLInputElement {
  const input = document.createElement('input');
  Object.assign(input, { type, name, value });
  const label = document.createElement('label');
  label.append(input, t(labelKey));
  return input;
}

function groupOf(inputs: HTMLInputElement[], { labelKey }: SettingDefinition): HTMLElement {
  const group = document.createElement('fieldset');
  const title = document.createElement('legend');
  title.textContent = t(labelKey);
  group.append(title, ...inputs.map((input) => input.parentElement!));
  return group;
}

/** Also gives the control its name. */
function labelFor(
  input: HTMLInputElement | HTMLSelectElement,
  { key, labelKey, experimental }: SettingDefinition,
): HTMLLabelElement {
  input.id = input.name = key;
  const label = document.createElement('label');
  label.htmlFor = input.id;
  label.textContent = t(labelKey);
  if (experimental) {
    const badge = document.createElement('span');
    badge.className = 'badge';
    badge.textContent = t('optionsExperimental');
    label.append(' ', badge);
  }
  return label;
}
