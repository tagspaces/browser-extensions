# Release checklist

The steps of a release, and what the automatic tests can't check. Use the packages that will be published, not a test build.

## Prepare

- [ ] The version is right: `npm version <version> --no-git-tag-version` changes `package.json` and `package-lock.json`
- [ ] `CHANGELOG.md` has an entry for this version, with the release date
- [ ] New and changed texts are at Transifex: `./tx push -s -t` sends the English texts and the translations. `npm run push-i18n` sends only the translations, so new texts would be missing there. The output has to name every language as sent, and none as skipped
- [ ] Corrections made at Transifex are in `_locales/`. `npm run update-i18n` doesn't bring them: it leaves every language file alone that exists already, and only copies `de_DE` to `de`. After the step above, `./tx pull -a` brings them and overwrites the files here. Check the result with `git diff`, and copy `_locales/de_DE/messages.json` to `_locales/de/`
- [ ] Lint, type check, unit tests, tests of the builds and browser tests pass (see "Test" in `README.md`)
- [ ] `npx web-ext lint --source-dir build/firefox` shows no errors
- [ ] `npm run package` wrote three files to `../builds/`: `tagspaces-chrome-<version>.zip`, `tagspaces-firefox-<version>.zip` and `tagspaces-firefox-<version>-sources.zip`
- [ ] The source archive builds the same extension: unpack it in an empty folder and run `npm ci && npm run build:firefox`. `diff -r` finds no difference between `build/firefox/` there and the unpacked Firefox package

## Formats

What "saves the right file" means below. The file opens, shows what was on the page, and its name has the title and the tags.

| Button in the popup | Item in the right-click menu | Chrome, Edge, Brave | Firefox |
| --- | --- | --- | --- |
| Save editable page | Save page as HTML, Save selection as HTML | `.html` | `.html` |
| Save editable page, with "markdown" chosen above the preview | Save page as Markdown, Save selection as Markdown | `.md` | `.md` |
| Save complete page | Save complete page | `.mhtml` | `.pdf`, and the browser always asks where to save it |
| Take Screenshot | Screenshot: visible area | `.png`, or `.webp` or `.jpg` if chosen in the settings | the same |
| Full-Page Screenshot | Screenshot: full page | as above | as above |
| Create Bookmark | Save bookmark, Save link as bookmark | `.url` | `.html` |
| Download File, only there if the tab shows a file such as an image or a PDF | none | the format of the file | the same |
| none | Save image | the format of the image | the same |
| none | Edit and save… | opens a window with preview, title, tags and the buttons of the popup | the same |

## Test pages

`node e2e/release-pages.mjs` serves these pages until it is stopped with Ctrl+C:

- `http://127.0.0.1:8123/large` has 115 MB of pictures
- `http://127.0.0.1:8123/tall` is 60,000 pixels high, with a number at every 1,000
- `http://127.0.0.1:8123/other` has a picture from another website
- `http://127.0.0.1:8123/normal` and `/private` set a cookie. For every picture on them that is loaded, the terminal shows the cookie that came along

## Update from the last version

For 5.0.0, that is 4.1.7. To get its packages, run this in an empty folder. They are then in `builds/`:

```
mkdir builds
git clone https://github.com/tagspaces/browser-extensions.git clipper
cd clipper
git checkout v4.1.7
yarn install && yarn package
```

### Chrome

Loading an unpacked extension never asks for permissions. Google's [Extension Update Testing Tool](https://github.com/GoogleChromeLabs/extension-update-testing-tool) makes real updates from packages on this computer. Use a new Chrome profile.

1. Clone the tool, run `npm install` and `npm start` in its folder, and open `http://localhost:8080`
2. Drag the old Chrome package onto the page and follow the steps there to install it
3. Change some settings, and the keyboard shortcut at `chrome://extensions/shortcuts`
4. Drag the new Chrome package onto the page, and click "Update" at `chrome://extensions`

- [ ] The new version is there and turned on. Chrome didn't turn it off and doesn't ask for new permissions
- [ ] The settings are still as changed
- [ ] The keyboard shortcut is still as changed, and opens the popup

### Firefox

A real update needs Firefox Developer Edition or Nightly, because other editions only install signed packages. Mozilla describes it under [Test permission requests](https://extensionworkshop.com/documentation/develop/test-permission-requests/). Use a new profile.

1. In `about:config`, set `xpinstall.signatures.required` to `false`, and create `extensions.checkUpdateSecurity` and `extensions.install.requireSecureOrigin` as `false`
2. Unpack both Firefox packages. In each `manifest.json`, add `"update_url": "http://127.0.0.1:8000/updates.json"` next to `"id"`. Pack each again, with `manifest.json` at the top level, as `old.xpi` and `new.xpi`
3. Put both into one folder, with this as `updates.json`. The versions are those of the two packages:

   ```json
   {
     "addons": {
       "jid1-FBaMKxTifTSahQ@jetpack": {
         "updates": [
           { "version": "4.1.7", "update_link": "http://127.0.0.1:8000/old.xpi" },
           { "version": "5.0.0", "update_link": "http://127.0.0.1:8000/new.xpi" }
         ]
       }
     }
   }
   ```

4. In that folder, run `python3 -m http.server 8000 --bind 127.0.0.1`. Open `http://127.0.0.1:8000/old.xpi` and install it
5. Change some settings, and the keyboard shortcut: `about:addons`, gear icon, "Manage Extension Shortcuts"
6. `about:addons`, gear icon, "Check for Updates"

- [ ] The new version is there, and Firefox didn't ask for new permissions
- [ ] The settings are still as changed
- [ ] The keyboard shortcut is still as changed, and opens the popup

## Chrome

- [ ] Every button of the popup saves the right file
- [ ] Every item of the right-click menu, with a real right-click, saves the right file
- [ ] "Always ask where to save" is on: the system's window opens with the right name, and the file is where it was saved
- [ ] The same, but cancel that window: there is no file, and neither the popup nor the toolbar button shows an error
- [ ] Unpin the icon from the toolbar and take away the access to websites (`chrome://extensions`, "Details", "Site access", "On click"). Open `/other`, right-click the picture and choose "Save image". A small window opens and says "The extension has no access to this website."
- [ ] `/large`: "Save editable page" and "Save complete page" each save a file of about 155 MB that opens with all pictures
- [ ] `/tall`, format PNG, "Full-Page Screenshot": takes about a minute. On a normal screen, the picture is 60,000 pixels high and has all numbers up to 59000. On a high-resolution screen such as Retina, the popup says "The page is too large to save this way.", because the picture would have more than 65,535 pixels

## Edge and Brave

- [ ] Edge: every item of the right-click menu saves the right file
- [ ] Brave: every item of the right-click menu saves the right file

## Firefox

- [ ] Every button of the popup saves the right file
- [ ] Every item of the right-click menu saves the right file
- [ ] "Always ask where to save" is on: the system's window opens with the right name, and the file is where it was saved
- [ ] The same, but cancel that window: there is no file, and neither the popup nor the toolbar button shows an error
- [ ] "Save complete page" in the popup: the browser suggests the title of the page with `.pdf`, the popup stays open, and the PDF shows the page
- [ ] "Save complete page" in the right-click menu: the PDF shows the page
- [ ] "Edit and save…", then "Save complete page" in that window: the PDF shows the page, not the window
- [ ] Take away the access to all websites: `about:addons`, TagSpaces Web Clipper, "Permissions". The popup shows "Allow access". Press it and agree: the popup stays open and shows the page. If it closes, it has to show the page when it is opened again
- [ ] Take the access away again. On `/other`, "Save page as HTML" in the right-click menu still saves the page. "Save image" for the picture fails: the toolbar button shows "!" and its tooltip says "The extension has no access to this website."
- [ ] The gear in the popup opens the settings, and the popup is not in the way
- [ ] On `https://addons.mozilla.org`, the popup says "The browser does not allow extensions to read this page."
- [ ] `/large`: "Save editable page" saves a file of about 155 MB that opens with all pictures
- [ ] `/tall`, format PNG, "Full-Page Screenshot": as in Chrome

## Private windows

Allow the extension in private windows first: "Allow in Incognito" at `chrome://extensions` under "Details", "Run in Private Windows" at `about:addons`. Do each check in both browsers.

- [ ] In a private window, "Save editable page" in the popup and "Save page as HTML" in the right-click menu each save the right file
- [ ] Open `/normal` in a normal window, then `/private` in a private one. Open the popup there with the toolbar button and save the page as HTML. From the moment `/private` was opened, the terminal never shows `window=normal`
- [ ] Chrome: the preview in that popup shows the text, but not the picture
- [ ] Firefox: the files are not in the list of downloads of the normal windows. In Chrome they can be, because it doesn't let extensions choose

## Publish

- [ ] Read Mozilla's current rules on [declaring data collection](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/). In December 2026, extensions from before November 2025 didn't have to declare anything. An extension that collects nothing declares `data_collection_permissions: { required: ['none'] }` under `browser_specific_settings.gecko` in `wxt.config.ts`. Once declared, it has to stay in all later versions
- [ ] Read Mozilla's current rules on [source code](https://extensionworkshop.com/documentation/publish/source-code-submission/)
- [ ] The section "Building it from the source archive" in `README.md` names the versions of Node.js and npm that the package was built with
- [ ] Chrome Web Store and Edge Add-ons: `tagspaces-chrome-<version>.zip`
- [ ] Add-ons for Firefox: `tagspaces-firefox-<version>.zip`, and `tagspaces-firefox-<version>-sources.zip` as its source code
