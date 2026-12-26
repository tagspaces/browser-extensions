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
  updateSetting,
  withDefaults,
  type SettingDefinition,
  type Settings,
} from '../shared/settings';
import { CONTROLS } from './options-controls';

/** The sections, in this order. */
const SECTIONS: Record<SettingDefinition['section'], () => string> = {
  saving: () => t('optionsSectionSaving'),
  screenshots: () => t('optionsSectionScreenshots'),
  tags: () => t('optionsSectionTags'),
  menu: () => t('optionsSectionMenu'),
};

/** What there is to know about a setting in Firefox. */
const FIREFOX_NOTES: Partial<Record<keyof Settings, () => string>> = {
  alwaysAskWhereToSave: () => t('optionsPdfNote'),
};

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
  /** Each shows the value of one setting, unless the user is typing there. */
  const followers: (() => void)[] = [];

  /** PNG has no quality to choose. */
  function updateQuality(): void {
    root.querySelector<HTMLInputElement>('#screenshotQuality')!.disabled =
      root.querySelector<HTMLSelectElement>('#screenshotFormat')!.value === 'png';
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
    for (const showSaved of followers) showSaved();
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
    const control = CONTROLS[definition.control](definition);
    control.show(saved[key]);

    const setting = document.createElement('div');
    setting.className = 'setting';
    setting.append(...control.elements);
    const note = import.meta.env.BROWSER === 'firefox' && FIREFOX_NOTES[key];
    if (note) addText(setting, 'note', `${key}-note`).textContent = note();
    const problem = addText(setting, 'problem', `${key}-problem`);
    problem.role = 'alert';
    section.append(setting);

    /** How often each part was changed. */
    const turns = new Map<HTMLElement, number>();
    /** The parts whose last change could not be stored. */
    const failed = new Set<HTMLElement>();
    /** What was stored after that. Something else then comes from elsewhere. */
    let known: string | undefined;
    /** What was read last can't be stored. */
    let invalid = false;
    /** The changes of this setting that are on their way. */
    let pending = 0;

    /** Shows the reason, if there is one, and links the parts to it. */
    function showProblem(): void {
      problem.textContent = invalid
        ? control.invalid!
        : failed.size
          ? t('optionsSaveFailed')
          : '';
      for (const part of control.parts) {
        const texts = [note && `${key}-note`, (invalid || failed.has(part)) && problem.id];
        setAttribute(part, 'aria-describedby', texts.filter(Boolean).join(' '));
        setAttribute(part, 'aria-invalid', invalid ? 'true' : '');
      }
    }
    showProblem();

    followers.push(() => {
      if (control.isEditing?.()) return;
      control.show(saved[key]);
      if (!failed.size) return;
      const now = JSON.stringify(saved[key]);
      known ??= now;
      if (now === known) return;
      failed.clear();
      showProblem();
    });

    async function store(part: HTMLElement): Promise<void> {
      const turn = (turns.get(part) ?? 0) + 1;
      turns.set(part, turn);
      const isLatest = () => turns.get(part) === turn;
      const change = control.read(part);
      updateQuality();
      invalid = change === undefined;
      if (change === undefined) return showProblem();
      // Not while something else is being stored, which this then undoes.
      if (!pending && control.isUnchanged?.()) {
        failed.delete(part);
        showProblem();
        // What is stored can be another value by now.
        return follow();
      }

      storing++;
      pending++;
      const stored = queue.then(async () => {
        if (typeof change === 'function') return updateSetting(key, change);
        await saveSetting(key, change);
        return change;
      });
      queue = stored.catch(() => {});
      try {
        const value = await stored;
        saved = { ...saved, [key]: value };
        known = undefined;
        control.accept?.(value, isLatest());
        // Another change may be on its way, which counts then.
        if (!isLatest()) return;
        failed.delete(part);
        showProblem();
      } catch (error) {
        console.warn(`${key} could not be stored`, error);
        if (!isLatest()) return;
        failed.add(part);
        known = undefined;
        showProblem();
      } finally {
        storing--;
        pending--;
        // Takes back what could not be stored.
        void follow();
      }
    }

    for (const part of control.parts) {
      part.addEventListener('change', () => void store(part));
      if (definition.control === 'range')
        part.addEventListener('pointerdown', (event) => {
          // Another button may be released in a menu, which nothing here hears of.
          if (event.button === 0) dragging = true;
        });
      // What changed elsewhere meanwhile
      if (control.isEditing) part.addEventListener('blur', () => void follow());
    }
  }

  for (const [name, title] of Object.entries(SECTIONS)) {
    const section = addSection(root.querySelector('#sections')!, name, title());
    for (const definition of SETTINGS)
      if (definition.section === name) addSetting(section, definition);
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

function addText(parent: HTMLElement, className: string, id: string): HTMLElement {
  const line = document.createElement('p');
  Object.assign(line, { className, id });
  parent.append(line);
  return line;
}

/** An empty value takes the attribute away. */
function setAttribute(element: HTMLElement, name: string, value: string): void {
  if (value) element.setAttribute(name, value);
  else element.removeAttribute(name);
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
