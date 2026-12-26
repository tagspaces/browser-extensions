# Release checklist

What the automatic tests can't check, and the steps of a release. Use the packages that will be published, not a test build.

## Prepare

- [ ] The version is right: `npm version <version> --no-git-tag-version` changes `package.json` and `package-lock.json`
- [ ] `CHANGELOG.md` has an entry for this version, with the release date
- [ ] New or changed texts are at Transifex: `npm run push-i18n`. Do this before the next `npm run update-i18n`, which would otherwise overwrite them
- [ ] Lint, type check, unit tests, tests of the builds and browser tests pass (see "Test" in `README.md`)
- [ ] `npx web-ext lint --source-dir build/firefox` shows no errors
- [ ] `npm run package` wrote the three files to `../builds/`
- [ ] The source archive, unpacked in an empty folder, builds the same extension: after `npm ci && npm run build:firefox`, `build/firefox/` equals the contents of the Firefox package

## Update from the last version

For version 5.0.0, that is 4.1.7.

- [ ] Chrome: no question about permissions, and the extension stays on
- [ ] Firefox: no question about permissions, and the extension stays on
- [ ] Both: the settings are kept
- [ ] Both: a customized keyboard shortcut is kept

## Chrome

- [ ] Every button of the popup saves the right file
- [ ] Every item of the right-click menu, with a real right-click, saves the right file. This includes both screenshots
- [ ] "Always ask where to save": the browser's window opens, and saving works
- [ ] "Always ask where to save": cancel the browser's window. Nothing is saved, and no error is shown
- [ ] Toolbar icon not pinned: when a save from the right-click menu fails, a small window opens with the reason. To make one fail, take away the extension's access to the website
- [ ] A page of more than 100 MB
- [ ] A full-page screenshot of a page that is 60,000 pixels high

## Edge and Brave

- [ ] Edge: every item of the right-click menu, including both screenshots
- [ ] Brave: every item of the right-click menu, including both screenshots

## Firefox

- [ ] Every button of the popup saves the right file
- [ ] Every item of the right-click menu saves the right file
- [ ] "Save complete page" from the popup: the browser suggests the title of the page with `.pdf`, the popup stays open, and the file is right
- [ ] "Save complete page" from the right-click menu: the PDF is right
- [ ] "Save complete page" from the window that asks for title and tags: the PDF is right
- [ ] Take away the access to all websites in `about:addons`. The popup shows "Allow access". Press it and agree: the popup stays open and shows the page. If it closes, it works when it is opened again
- [ ] The same from the right-click menu
- [ ] The gear in the popup opens the settings, and the popup is not in the way
- [ ] On addons.mozilla.org, the popup says "The browser does not allow extensions to read this page."
- [ ] A page of more than 100 MB
- [ ] A full-page screenshot of a page that is 60,000 pixels high

## Private windows

Allow the extension in private windows first.

- [ ] Chrome: saving from the popup and from the right-click menu works
- [ ] Chrome: the preview in the popup shows no images of the page, and the website gets no cookies of the normal windows
- [ ] Firefox: saving from the popup and from the right-click menu works
- [ ] Firefox: the files are not in the list of downloads of the normal windows
- [ ] Chrome: look whether the files are in the list of downloads of the normal windows. Chrome doesn't let extensions prevent that everywhere

## Publish

- [ ] Read Mozilla's current rules on [declaring data collection](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/). In December 2026, extensions from before November 2025 didn't have to declare anything. An extension that collects nothing declares `data_collection_permissions: { required: ['none'] }` under `browser_specific_settings.gecko` in `wxt.config.ts`. Once declared, it has to stay in all later versions
- [ ] Read Mozilla's current rules on [source code](https://extensionworkshop.com/documentation/publish/source-code-submission/)
- [ ] Chrome Web Store: `tagspaces-chrome-<version>.zip`
- [ ] Edge Add-ons: `tagspaces-chrome-<version>.zip`
- [ ] Add-ons for Firefox: `tagspaces-firefox-<version>.zip`, and `tagspaces-firefox-<version>-sources.zip` as its source code. The section "Building it from the source archive" in `README.md` names the versions of Node.js and npm that the package was built with
