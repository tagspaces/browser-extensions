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

// The settings page: made from the list of settings. Every change is stored at once.
import { browser } from 'wxt/browser';
import { t, translatePage } from '../shared/i18n';
import {
  onSettingsChanged,
  readSettings,
  saveSetting,
  SETTINGS,
  withDefaults,
  type SettingDefinition,
  type Settings,
} from '../shared/settings';

type Value = Settings[keyof Settings];

/** What the user operates to change one setting. */
interface Control {
  /** With their label */
  elements: HTMLElement[];
  input: HTMLInputElement | HTMLSelectElement;
  read(): Value;
  show(value: Value): void;
}

/** The sections shown, in this order. */
const SECTIONS: Partial<Record<SettingDefinition['section'], () => string>> = {
  saving: () => t('optionsSectionSaving'),
  screenshots: () => t('optionsSectionScreenshots'),
  tags: () => t('optionsSectionTags'),
};

const CONTROLS: Partial<
  Record<SettingDefinition['control'], (definition: SettingDefinition) => Control>
> = { checkbox, select, range };

// Known, but not offered yet
const NOT_YET: (keyof Settings)[] = ['downloadSubfolder', 'alwaysAskWhereToSave'];

/** Shows the settings in `root`. Without values, it shows the defaults and says why. */
export function renderOptions(root: HTMLElement, settings: Settings | undefined): void {
  buildLayout(root);
  translatePage(root.ownerDocument);
  root.querySelector('#extVersion')!.textContent = `v${browser.runtime.getManifest().version}`;

  const notice = root.querySelector('#notice')!;
  if (!settings) notice.textContent = t('optionsLoadFailed');

  /** What is stored, as far as the page knows. */
  let saved = settings ?? withDefaults({});
  /** Changes are stored one after another, so that the last one counts. */
  let queue: Promise<unknown> = Promise.resolve();
  let storing = 0;
  let dragging = false;
  let latestRead = 0;
  const controls = new Map<keyof Settings, Control>();

  /** PNG has no quality to choose. */
  function updateQuality(): void {
    controls.get('screenshotQuality')!.input.disabled =
      controls.get('screenshotFormat')!.read() === 'png';
  }

  /** Shows what is stored, unless the user is in the middle of a change. */
  async function follow(): Promise<void> {
    const turn = ++latestRead;
    const isBusy = () => dragging || storing > 0;
    // Called again after that.
    if (isBusy()) return;
    try {
      const current = await readSettings();
      if (turn !== latestRead || isBusy()) return;
      saved = current;
      notice.textContent = '';
    } catch (error) {
      console.warn('The settings could not be read', error);
      if (turn !== latestRead || isBusy()) return;
    }
    for (const [key, control] of controls) control.show(saved[key]);
    updateQuality();
  }

  function endDrag(): void {
    if (!dragging) return;
    // The slider reports its change after this event.
    setTimeout(() => {
      dragging = false;
      void follow();
    });
  }

  function addSetting(section: HTMLElement, definition: SettingDefinition): void {
    const { key } = definition;
    const control = CONTROLS[definition.control]!(definition);
    controls.set(key, control);
    control.show(saved[key]);

    const problem = document.createElement('p');
    problem.className = 'problem';
    problem.role = 'alert';
    const setting = document.createElement('div');
    setting.className = 'setting';
    setting.append(...control.elements, problem);
    section.append(setting);

    if (definition.control === 'range')
      control.input.addEventListener('pointerdown', () => {
        dragging = true;
      });

    let latest = 0;
    control.input.addEventListener('change', async () => {
      const turn = ++latest;
      const value = control.read();
      updateQuality();
      storing++;
      const stored = queue.then(() => saveSetting(key, value));
      queue = stored.catch(() => {});
      try {
        await stored;
        saved = { ...saved, [key]: value };
        if (turn === latest) problem.textContent = '';
      } catch (error) {
        console.warn(`${key} could not be stored`, error);
        // Another change may be on its way, which counts then.
        if (turn === latest) problem.textContent = t('optionsSaveFailed');
      } finally {
        storing--;
        // Takes back what could not be stored.
        void follow();
      }
    });
  }

  for (const [name, title] of Object.entries(SECTIONS)) {
    const section = addSection(root.querySelector('#sections')!, name, title());
    for (const definition of SETTINGS)
      if (definition.section === name && !NOT_YET.includes(definition.key))
        addSetting(section, definition);
  }
  updateQuality();

  // A slider can be released anywhere.
  root.ownerDocument.addEventListener('pointerup', endDrag);
  root.ownerDocument.addEventListener('pointercancel', endDrag);
  onSettingsChanged(() => void follow());
}

function addSection(parent: HTMLElement, name: string, title: string): HTMLElement {
  const heading = document.createElement('h2');
  heading.id = `section-${name}`;
  heading.textContent = title;
  const section = document.createElement('section');
  section.role = 'group';
  section.setAttribute('aria-labelledby', heading.id);
  section.append(heading);
  parent.append(section);
  return section;
}

// ------------------------------------------------------------------------ the controls

function checkbox(definition: SettingDefinition): Control {
  const input = document.createElement('input');
  input.type = 'checkbox';
  const label = labelFor(input, definition);
  return {
    elements: [input, label],
    input,
    read: () => input.checked,
    show: (value) => {
      input.checked = value as boolean;
    },
  };
}

function select(definition: SettingDefinition): Control {
  const input = document.createElement('select');
  for (const [value, name] of Object.entries(definition.options!)) input.add(new Option(name, value));
  const label = labelFor(input, definition);
  return {
    elements: [label, input],
    input,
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
    input,
    read: () => Number(input.value),
    show: (value) => {
      input.value = String(value);
      showNumber();
    },
  };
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

// Fixed text only.
function buildLayout(root: HTMLElement): void {
  root.classList.add('options');
  root.innerHTML = `
    <header>
      <span class="logo"><img src="/images/web-clipper-logo.svg" alt="" /></span>
      <h1 data-i18n="optionsTitle"></h1>
    </header>
    <p id="notice" class="problem" role="alert"></p>
    <div id="sections"></div>
    <footer>
      <a href="https://www.tagspaces.org/legal/agplv3/" target="_blank" data-i18n="optionsLicenseLink"></a>
      <a href="https://www.tagspaces.org/legal/privacy-webclipper/" target="_blank" data-i18n="optionsPrivacyLink"></a>
      <a href="https://docs.tagspaces.org/web-clipper/" target="_blank" data-i18n="optionsTutorialLink"></a>
      <a href="https://github.com/tagspaces/browser-extensions/blob/master/CHANGELOG.md" target="_blank" data-i18n="optionsChangelogLink"></a>
      <span id="extVersion"></span>
    </footer>
  `;
}
