# Release checklist

The steps of a release, and what the automatic tests can't check. Use the packages that will be published, not a test build.

## Prepare

- [ ] The version is right: `npm version <version> --no-git-tag-version` changes `package.json` and `package-lock.json`
- [ ] `CHANGELOG.md` has an entry for this version, with the release date
- [ ] Corrections made at Transifex are in `_locales/`. This comes before the next line, because sending overwrites them there:
  1. `./tx pull -a -d --keep-new-files` writes Transifex's version of each language next to ours, as `messages.json.new`. Our files stay as they are
  2. `for file in _locales/*/messages.json.new; do git diff --no-index "${file%.new}" "$file"; done` shows the differences
  3. Take over what is better there. Texts that are older there, or still English, stay as we have them. After a change in `de_DE`, copy its `messages.json` to `de/`
  4. `rm _locales/*/messages.json.new`, and delete folders that are new: they are languages that Transifex has and the extension doesn't
- [ ] New and changed texts are at Transifex: `./tx push -s -t` sends the English texts and the translations. Its output says "Done" for the English texts and for every language. A folder that it doesn't name has no language at Transifex. "Skipping" means that Transifex has a newer version. If its corrections are taken over as above, `./tx push -s -t -f` sends ours all the same. If the command stops halfway, run it again: for changed English texts, Transifex drops the translations until ours arrive
- [ ] `git status --short _locales` shows nothing: no `.new` file, no new folder, and all corrections are committed

`npm run update-i18n` and `npm run push-i18n` don't replace these steps. The first leaves every language file alone that exists already, and copies `de_DE` to `de`. The second sends only the translations, so new texts would be missing.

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
| Create Bookmark | Save bookmark, Save link as bookmark | `.html`, a small page with the title as a link | the same |
| Download File, only there if the tab shows a file such as an image or a PDF | none | the format of the file | the same |
| none | Save image | the format of the image | the same |
| none | Edit and save… | opens the popup at the toolbar button, with what was clicked. In a window without a toolbar, a window of its own with the same content opens instead | the same, and the window opens also over a page in full screen |

An article in Wikipedia has all that this takes: text to select, links and pictures. For "Download File", open one of the pictures in its own tab.

## Test pages

`node e2e/release-pages.mjs` serves these pages until it is stopped with Ctrl+C. Leave it running for the sections below, which name them by the last part, such as `/large`:

- `http://127.0.0.1:8123/large` has 115 MB of pictures
- `http://127.0.0.1:8123/tall` is 60,000 pixels high, with a number at every 1,000
- `http://127.0.0.1:8123/other` has a picture from another website
- `http://127.0.0.1:8123/normal` and `/private` set a cookie. For every picture on them that is loaded, the terminal shows the cookie that came along

## Update from the last version

For 5.0.0, that is 4.1.7. To get its packages, run this in an empty folder. They are then in `builds/`. `5ce5d70` is the commit of 4.1.7:

```
mkdir builds
git clone https://github.com/tagspaces/browser-extensions.git clipper
cd clipper
git checkout 5ce5d70
yarn install && yarn package
```

### Chrome

Loading an unpacked extension never asks for permissions. Google's [Extension Update Testing Tool](https://github.com/GoogleChromeLabs/extension-update-testing-tool) makes real updates from packages on this computer. Use it with Chromium, which takes such packages as they are. Don't follow its steps under "Install via Policy": they change all profiles of Google Chrome on this computer.

1. In an empty folder, run `npx @puppeteer/browsers install chromium@latest`. It shows where the program is. Start that with a new profile: `"<path of the program>" --user-data-dir="$PWD/profile"`. On Windows, use PowerShell, with `& ` before the command
2. Clone the tool, and run `npm install` and `npm start` in its folder. Leave it running until the last check here: when it starts again, it gives the extension another ID, and there is no update
3. In Chromium, open `http://localhost:8080` and drag the old Chrome package onto the page. Under "Install manually", click "Download" and save the file
4. At `chrome://extensions`, turn on "Developer mode". Drag the saved file onto that page and agree to add the extension
5. Change some settings, and the keyboard shortcut at `chrome://extensions/shortcuts`
6. Drag the new Chrome package onto the page of the tool, and click "Update" at `chrome://extensions`

- [ ] The new version is there and turned on. Chromium didn't turn it off and doesn't ask for new permissions
- [ ] The settings are still as changed
- [ ] The keyboard shortcut is still as changed, and opens the popup

Then quit Chromium and stop the tool. Both folders can be deleted.

### Firefox

A real update needs Firefox Developer Edition or Nightly, because other editions only install signed packages. Mozilla describes it under [Test permission requests](https://extensionworkshop.com/documentation/develop/test-permission-requests/).

1. In an empty folder, run `mkdir profile`, then start Firefox with that folder as its profile: `"<path of Firefox>" --new-instance --profile "$PWD/profile"`. Your own Firefox can stay open, but do everything else in the window that opens. The path is shown at `about:support`, as "Application Binary". It is usually:
   - macOS: `/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox`
   - Windows: `C:\Program Files\Firefox Developer Edition\firefox.exe`. Use PowerShell, with `& ` before the command
   - Linux: `firefox` in the folder where it was unpacked
2. In `about:config`, set `xpinstall.signatures.required` to `false`, and create `extensions.checkUpdateSecurity` and `extensions.install.requireSecureOrigin` as `false`
3. Unpack both Firefox packages. In each `manifest.json`, add `"update_url": "http://127.0.0.1:8000/updates.json"` next to `"id"`. Pack each again, with `manifest.json` at the top level, as `old.xpi` and `new.xpi`
4. Put both into one folder, with this as `updates.json`. The versions are those of the two packages:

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

5. In that folder, run `python3 -m http.server 8000 --bind 127.0.0.1`. Open `http://127.0.0.1:8000/old.xpi` and install it
6. Change some settings, and the keyboard shortcut: `about:addons`, gear icon, "Manage Extension Shortcuts"
7. `about:addons`, gear icon, "Check for Updates"

- [ ] The new version is there, and Firefox didn't ask for new permissions
- [ ] The settings are still as changed
- [ ] The keyboard shortcut is still as changed, and opens the popup

Then close that window and stop the server. The folder with the profile and the one with `old.xpi` and `new.xpi` can be deleted.

## Chrome

Unpack the Chrome package. In a new profile of Google Chrome, open `chrome://extensions`, turn on "Developer mode", click "Load unpacked" and choose the folder. Pin the icon: click the puzzle piece in the toolbar, then the pin next to TagSpaces Web Clipper.

Every line starts like this: the icon is pinned, the extension has access to all sites, and the settings are those of a new installation. A line that changes any of it ends with changing it back.

- [ ] Every button of the popup saves the right file
- [ ] "Copy to clipboard", the button above the preview, on an article in Wikipedia with pictures: the popup stays open and says "Copied". Paste into a text editor, a word processor and a note in TagSpaces. With "simplified", the text editor gets plain text with a line for each paragraph, and the word processor gets headings, links and, if it loads them from the web, pictures. With "markdown", all of them get the same Markdown. Select a paragraph and open the popup again: with "selection", only that is copied
- [ ] Every item of the right-click menu, with a real right-click, saves the right file
- [ ] "Edit and save…", with a real right-click on a page, on selected text, and on selected text in a frame: each time the popup opens at the toolbar button and shows that, and no other window opens. "Take Screenshot" and "Full-Page Screenshot" work from there. Close the popup, select something else and open it with the button: it shows what is selected now
- [ ] Unpin the icon and choose "Edit and save…" again: the popup opens all the same. Pin the icon again
- [ ] Set "Site access" to "On click" at `chrome://extensions`, "Details", and choose "Edit and save…" on a website: the popup shows the page, and "Take Screenshot" saves a picture. Set "Site access" to "On all sites" again
- [ ] In the console of a website (F12), run `open('/', '', 'popup')`. In the window without a toolbar that opens, choose "Edit and save…": a window of its own opens with the page, and no popup
- [ ] Put a video or a page in full screen with its own button, and choose "Edit and save…" there: the popup opens, or else a window of its own. Not both, and not nothing. The same with the window in full screen (F11, on a Mac the green button)
- [ ] Turn the extension off and on again with its switch at `chrome://extensions`: on a website, the right-click menu still has all items
- [ ] Turn on "Always ask where to save" in the settings and save a page. The system's window opens with the right name, and the file is where it was saved
- [ ] Save a page with "Save page as HTML" in the right-click menu, and leave the system's window open for six minutes before you save there. The file has all of the page
- [ ] Save again, but cancel that window: there is no file, and neither the popup nor the toolbar button shows an error. Turn "Always ask where to save" off again
- [ ] Unpin the icon, and take away the access to websites: `chrome://extensions`, "Details", "Site access", "On click". Open `/other`, right-click the picture and choose "Save image". A small window opens and says "The extension has no access to this website." Set "Site access" to "On all sites" again, and pin the icon again
- [ ] Set "Site access" to "On click" in the same way and open `/other`. Above the preview, the popup says "Without access to this website, its images can't be included in the file." "Save editable page" saves the page, with only a link to the picture. Press "Allow access" and agree, and open the popup again if it has closed: the text is gone, and the picture is in the file now. Check that "Site access" is "On all sites" again
- [ ] Open two pages next to each other in Chrome's split view (right-click a link, then "Open link in split view"). Click into the left page: "Take Screenshot" and "Full-Page Screenshot" each save a picture of that page alone. Do the same with the right page
- [ ] `/large`: "Save editable page" and "Save complete page" each save a file of about 155 MB that opens with all pictures
- [ ] `/tall`, "Full-Page Screenshot": takes about a minute. On a normal screen, the picture is 60,000 pixels high and has all numbers up to 59000. On a high-resolution screen such as Retina, the popup says "The page is too large to save this way.", because the picture would have more than 65,535 pixels

## Edge and Brave

Load the same folder as in Chrome, at `edge://extensions` and `brave://extensions`. The settings stay as they are.

- [ ] Edge: every item of the right-click menu saves the right file
- [ ] Brave: every item of the right-click menu saves the right file
- [ ] In both, "Copy to clipboard": the same as in Chrome
- [ ] In both, "Edit and save…" opens the popup at the toolbar button, with the icon pinned and not pinned

## Firefox

Any edition will do. Start it as in step 1 of the update in Firefox, with a new empty folder as its profile. There, open `about:debugging`, choose "This Firefox", click "Load Temporary Add-on…" and choose the Firefox package. It is there until Firefox is closed. Pin the button, because a new installation doesn't have it on the toolbar: click the puzzle piece, then the gear next to TagSpaces Web Clipper, then "Pin to Toolbar".

Every line starts like this: the button is pinned, the extension has access to all websites, and the settings are those of a new installation. A line that changes any of it ends with changing it back.

- [ ] Every button of the popup saves the right file
- [ ] "Copy to clipboard": the same as in Chrome
- [ ] Every item of the right-click menu saves the right file
- [ ] "Edit and save…" on a page, on selected text, and on selected text in a frame: each time the popup opens at the toolbar button and shows that, and no other window opens. Close the popup, select something else and open it with the button: it shows what is selected now
- [ ] Unpin the button and choose "Edit and save…" again: the popup opens all the same. Pin the button again
- [ ] In the console of a website (F12), run `open('/', '', 'popup')`. In the window without a toolbar that opens, choose "Edit and save…": a window of its own opens with the page, and no popup stays open. "Save complete page" there: the PDF shows the page, not that window
- [ ] Put a video or a page in full screen with its own button, not with F11, and choose "Edit and save…" there: a window of its own opens with the page, and no popup stays open. Then put the window in full screen with F11 (on a Mac, with the green button) and choose it again: now the popup opens, and no window. On a page that extensions can't read, such as `https://addons.mozilla.org`, a window opens there instead of the popup. That is intended
- [ ] Turn on "Always ask where to save" in the settings and save a page as HTML. The system's window opens with the right name, and the file is where it was saved
- [ ] Save a page with "Save page as HTML" in the right-click menu, and leave the system's window open for six minutes before you save there. The file has all of the page
- [ ] Save again, but cancel that window: there is no file, and neither the popup nor the toolbar button shows an error. Turn "Always ask where to save" off again
- [ ] "Save complete page" in the popup: the browser suggests the title of the page with `.pdf`, the popup stays open, and the PDF shows the page
- [ ] "Save complete page" in the right-click menu: the PDF shows the page
- [ ] "Edit and save…", then "Save complete page" in the popup: the PDF shows the page
- [ ] Take away the access to all websites: `about:addons`, TagSpaces Web Clipper, "Permissions and data". On a website, the popup shows "Allow access". Press it and agree: the popup stays open and shows the page. If it closes, it has to show the page when it is opened again. The access is back now
- [ ] Take the access away in the same way. On `/other`, "Save page as HTML" in the right-click menu still saves the page. "Save image" for the picture fails: the toolbar button shows "!" and its tooltip says "The extension has no access to this website." Give the access back at the same place
- [ ] Unpin the button (right-click it), take the access away and repeat "Save image" on `/other`: a small window opens and says the same. Give the access back, and pin the button again
- [ ] The gear in the popup opens the settings, and the popup is not in the way
- [ ] On `https://addons.mozilla.org`, the popup says "The browser does not allow extensions to read this page."
- [ ] `/large`: "Save editable page" saves a file of about 155 MB that opens with all pictures. A file of less than 1 MB without pictures means that the access is still missing
- [ ] `/tall`, "Full-Page Screenshot": the same as in Chrome

## Private windows

Do each check in both browsers, with the extension as it is after the sections above: button pinned, access to all websites. If Firefox was closed since, start it with the same folder, load the add-on again, and check that the button is pinned. No private window is open. Then allow the extension in private windows: "Allow in Incognito" at `chrome://extensions` under "Details", "Run in Private Windows" at `about:addons`.

- [ ] In a private window, "Save editable page" in the popup and "Save page as HTML" in the right-click menu each save the right file. "Edit and save…" opens the popup in the private window, and shows the page. Close the private window
- [ ] Open `/normal` in a normal window, then `/private` in a private one. Open the popup there with the toolbar button and save the page as HTML. From the moment `/private` was opened, the terminal never shows `window=normal`
- [ ] Chrome: the preview in that popup shows the text, but not the picture
- [ ] Chrome: in the private window, open the picture of `/private` in its own tab (right-click it, "Open image in new tab"). The terminal shows `window=private` for that. "Download File" in the popup saves the picture, and the terminal shows `none` for it
- [ ] Firefox: the files are not in the list of downloads of the normal windows. In Chrome they can be, because it doesn't let extensions choose

Then close both browsers. The folder with Firefox's profile can be deleted, and so can the new profile of Chrome.

## Publish

- [ ] Read Mozilla's current rules on [declaring data collection](https://extensionworkshop.com/documentation/develop/firefox-builtin-data-consent/). In December 2026, extensions from before November 2025 didn't have to declare anything. An extension that collects nothing declares `data_collection_permissions: { required: ['none'] }` under `browser_specific_settings.gecko` in `wxt.config.ts`. Once declared, it has to stay in all later versions
- [ ] Read Mozilla's current rules on [source code](https://extensionworkshop.com/documentation/publish/source-code-submission/)
- [ ] The section "Building it from the source archive" in `README.md` names the versions of Node.js and npm that the package was built with
- [ ] Chrome Web Store and Edge Add-ons: `tagspaces-chrome-<version>.zip`
- [ ] Add-ons for Firefox: `tagspaces-firefox-<version>.zip`, and `tagspaces-firefox-<version>-sources.zip` as its source code
