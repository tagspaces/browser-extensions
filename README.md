[![firefox](https://img.shields.io/amo/v/tagspaces?style=flat-square&color=success)](https://addons.mozilla.org/firefox/addon/tagspaces/) 
[![chrome](https://img.shields.io/chrome-web-store/v/ldalmgifdlgpiiadeccbcjojljeanhjk?style=flat-square&color=success)](https://chromewebstore.google.com/detail/tagspaces-web-clipper/ldalmgifdlgpiiadeccbcjojljeanhjk?pli=1)

# TagSpaces Web Clipper for Chrome, Edge & Firefox

Saves web pages, selected text, screenshots, images and bookmarks as files on your computer.

## Downloads

- Google Chrome: [Chrome Web Store](https://chrome.google.com/webstore/detail/tagspaces/ldalmgifdlgpiiadeccbcjojljeanhjk)
- Mozilla Firefox: [Add-ons for Firefox](https://addons.mozilla.org/en-US/firefox/addon/tagspaces/)
- Microsoft Edge: [Edge Add-ons](https://microsoftedge.microsoft.com/addons/detail/tagspaces-web-clipper/dinjgbhjngaockabnagbonbfinanjpdn)

It needs Chrome or Edge 116, or Firefox 128, or a newer version.

## Features

- Save a page as an editable HTML file: only its main article, or all of it
- Save a page as Markdown, with its address, date and tags at the top if you like
- A user name and password in an address (`http://name:password@example.com/`) are not saved, except in a complete page
- Save a complete page as it looks: as MHTML, or as PDF in Firefox
- Save only the selected text, as HTML or Markdown
- Copy what the preview shows to the clipboard: as formatted text, or as Markdown. Images stay links to the website
- Take a screenshot of the visible area or of the whole page, as PNG, WebP or JPEG
- Save a page or a link as a bookmark: a small HTML file with the link and, for a page, a picture of it
- Save a single image, or the file that is open in the tab
- Change the title and add tags before saving. Tags become part of the file name, so that TagSpaces finds them
- Save pages from the popup or the right-click menu. "Edit and save…" in the menu opens the popup, or a window of its own if the browser can't do that. Single images and links are only in the menu, and the file in the tab is only in the popup
- Choose a subfolder in Downloads, or be asked for the place each time. Firefox always asks when it saves a PDF

## User manual

A user manual and tips are available in the TagSpaces' online [documentation](https://docs.tagspaces.org/web-clipper)

## Known Issues

Issues are tracked in the [issue tracker](https://github.com/tagspaces/browser-extensions/issues) of this GitHub repository

## Building it from the source archive

This section is for the reviewers of Mozilla's add-on store. It needs Node.js 22.12 or newer with npm, and an internet connection for the libraries. In the folder with this file, run:

```
npm ci
npm run build:firefox
```

The extension is then in `build/firefox/`, and its files are identical to those in the submitted package.

- The package was built on macOS with Node.js 22.24.0 and npm 11.21.1. Node.js 24.14.1 with npm 11.11.0 gives the same files
- [WXT](https://wxt.dev) builds the extension. It uses Vite, which bundles and minifies the code
- All tools and libraries are open source. `package-lock.json` has their exact versions
- `wxt.config.ts` has the settings of the build and the contents of the manifest

## Development

The commands in this section need the repository. The source archive has no tests.

### Install dependencies

```
npm ci
```

### Build

```
npm run build
```

- Chrome, Edge and Brave: `build/chrome/`
- Firefox: `build/firefox/`

`npm run build:safari` writes the version for Safari to `build/safari/`. It builds, but it can't save files yet.

To try it in Chrome:

- Open `chrome://extensions`
- Turn on "Developer mode"
- Click "Load unpacked" and select `build/chrome/`

To try it in Firefox:

- Open `about:debugging#/runtime/this-firefox`
- Click "Load Temporary Add-on…" and select `build/firefox/manifest.json`

### Test

```
npm run lint
npm run typecheck
npm run test:unit
```

The tests of the finished builds need all three builds:

```
npm run build && npm run build:safari
npm run test:build
```

The browser tests need Playwright's Chromium, a test build and the normal build for Chrome:

```
npx playwright install chromium
npm run build:e2e && npm run build:chrome
npm run test:e2e
```

They never open a browser window, also not with `--headed` or `--debug`: they use the clipboard, and with a window that would be yours. `npx playwright test --ui` shows what happens in each step.

To run them in another version of the browser, set `CLIPPER_BROWSER` to the path of the program. It has to be Chrome for Testing or Chromium, because Google Chrome loads no extension this way. `npx @puppeteer/browsers install chrome@stable`, run in another folder, downloads the current Chrome for Testing and shows the path:

```
CLIPPER_BROWSER="<path of the program>" npm run test:e2e
```

A version much newer than Playwright's own can fail because of Playwright. Then update Playwright first.

### Package

```
npm run package
```

This checks the types, builds the extension and writes three files to `../builds/`, next to this folder. Files of the same version are replaced.

- `tagspaces-chrome-<version>.zip` for the Chrome Web Store and Edge Add-ons
- `tagspaces-firefox-<version>.zip` for Add-ons for Firefox
- `tagspaces-firefox-<version>-sources.zip`, the sources for Mozilla's reviewers

[RELEASE-CHECKLIST.md](https://github.com/tagspaces/browser-extensions/blob/master/RELEASE-CHECKLIST.md) lists what to do and to check before a release.

## License

See [LICENSE](./LICENSE)

## Privacy Policy

Available on the TagSpaces' [webpage](https://www.tagspaces.org/legal/privacy-webclipper/)
