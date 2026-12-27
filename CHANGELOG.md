# Changelog

All notable changes to the TagSpaces Web Clipper browser extension are documented in this file.

## [5.0.0] - unreleased

### Added

- Right-click menu: save the selected text, the page, a screenshot, an image or a link without opening the popup. "Edit and save…" opens the popup with what was clicked, to change title and tags first. If the browser can't open the popup, for example Chrome before version 127, a window opens instead
- "Copy to clipboard" button above the preview. It copies what the preview shows: formatted text that you can paste into a word processor, or Markdown if that is chosen. Images are not included, only their address, so programs load them from the website
- Settings for the right-click menu: which items it shows, and whether it saves immediately or asks for title and tags first
- Settings for the save location: a subfolder in Downloads, and "Always ask where to save"
- Settings for screenshots: PNG, WebP or JPEG, and the quality
- The toolbar button shows when a save from the menu is running, done or failed. If the button is hidden, a small window tells why a save failed
- "Allow access" button for websites that the extension has no access to
- Dark mode for all of the popup and for the settings, and a right-to-left layout for Hebrew and Persian
- All texts are translated into all supported languages, and mistakes in older translations are corrected

### Changed

- "Download File" and Chrome's full-page screenshot follow the settings for the save location. Before, they always asked where to save
- Bookmarks are small `.html` files instead of `.url` files, because current versions of Chrome and Firefox don't let extensions save `.url` files
- "Markdown" saves the whole page if "full" was chosen before it. Before, it always saved the main article
- Tags taken from a page are kept in every script, for example Greek or Arabic, and can be a single character in Chinese and Japanese
- Images of more than 100 MB are not embedded in saved pages. Their address stays
- A user name and password in an address, as in `http://name:password@example.com/`, are left out of saved pages and bookmarks: from the address of the page and from its links and images. Only "Save complete page" keeps them, because the browser makes that file
- The settings open in their own tab
- Errors are shown in the popup, with a reason. If a file can't be saved, that includes what the browser says about it, for example that the disk is full
- In private windows, images are loaded without your cookies. In Chrome, the preview of such a page loads nothing from the web, so it doesn't show images. "Download File" works without your cookies there, too: a file that needs a login can't be saved that way
- Firefox no longer asks for access to all websites each time the popup opens
- Chrome or Edge 116, or Firefox 128, is the oldest supported version

### Fixed

- Saving a selection as Markdown failed
- Charts that a page draws as SVG were 100 pixels wide in HTML files, and missing in simplified pages, sometimes with the text next to them, and in Markdown files. In Markdown files they are embedded as images. Colors that only the style sheets of the page set are lost
- Simplified pages were missing images in elements with a class name such as "media-column", and several captioned images in a row
- Chrome showed English texts to users with Danish, Dutch, Slovak or Indonesian as their language
- Text that was selected on the page got in the way of saving the full page
- Closing the popup could cancel a save
- Tags typed without a space after the comma became a single tag in Markdown files
- Images offered in several sizes were not saved in the largest one, and some addresses of images and links were wrong
- Ordinary addresses with numbers, such as `example.com/2024/05/12`, got a tag with a location code. Only Google Maps, OpenStreetMap and HERE do now
- HERE maps got the wrong location code
- Files of pages without a title are called "untitled"
- Titles such as "Firefox 162.0" or "Node.js" lost their end in the name of the file. Now only the endings of files, such as `.pdf`, are cut off
- Very long file names are shortened, the title before the tags, and characters that the browser refuses are removed
- Text of a page could turn into HTML in Markdown files
- HTML files and the preview lost the text direction and the language of the page, so Hebrew or Arabic pages were aligned to the left
- Full-page screenshots were put together wrongly in Firefox with `privacy.resistFingerprinting` turned on

## [4.1.7] - 2026-11-15

### Changed

- Updated DOMPurify and Turndown

## [4.1.6] - 2026-04-08

### Added

- Minimal support for Brave browser
- Option to disable embedding images as data URLs in HTML and MD files
- Clear tags button, extract tags from page, embed meta in Markdown frontmatter
- i18n for the options page
- New E2E tests and a nightly build for GitHub Actions

### Fixed

- Sandboxing iframe for the preview
- E2E tests by adding xvfb-run
- Nightly builds, migration to Node 22

### Changed

- Marked the tag extraction as experimental feature
- Removed redundant `<all_urls>` from host_permissions
- Updated translations with the latest changes

## [4.1.5] - 2026-04-03

- Maintenance release

## [4.1.4] - 2026-03-31

### Added

- Initial implementatio for Safari web extension

### Changed

- Updated libraries
- Added web store descriptions
- Corrected German translations
- Added missing translations in all languages

## [4.1.3] - 2026-03-23

### Changed

- Updated translations
- Removed 3 obsolete languages and their translation files
- Updated DOMPurify version

## [4.1.2] - 2026-03-06

### Added

- E2E tests based on Playwright
- Unit tests
- Markdown extraction functionality

### Fixed

- Saving HTML pages with UTF-8 header by default

### Changed

- Replaced innerHTML with innerText for i18n
- Code optimizations

## [4.1.1] - 2026-02-04

### Changed

- Improved datetime formatting function
- Fixed issue with width of SVGs
- Added functionality for extracting the image with highest resolution from srcsets

## [4.1.0] - 2026-02-02

### Added

- Dedicated button for screenshotting whole page
- Function for offcanvas base64 image generation
- Alert on errors
- Code for removing sticky headers while taking fullscreen screenshot

### Fixed

- Wrong PDF file name on Firefox

### Changed

- CSS adjustments
- Updated libraries
- Considering browser limitations for taking screenshots

## [4.0.9] - 2026-01-30

### Added

- Function for screenshotting the whole webpage

### Fixed

- Capturing full page to consider device pixel ratio (DPR)

### Changed

- Refactored strings and code cleanup
- Updated libraries to latest versions
- Removed option for enabling Open Location Code

## [4.0.8] - 2025-04-14

### Fixed

- UI glitch

### Changed

- Updated libraries
- Updated translations

## [4.0.7] - 2025-01-07

### Fixed

- Incorrect CSS injection

### Changed

- Corrected the outputted HTML
- Removed save selection as HTML functionality
- Fixed UTF-8 recognition
- Updated README with badges

## [4.0.6] - 2024-07-11

### Fixed

- Issues with parsing images and links

## [4.0.5] - 2024-07-10

### Fixed

- Issue with embedding images and correcting relative links

## [4.0.4] - 2024-06-18

### Changed

- Improved handling of images with srcset
- Improved logo in dark mode

## [4.0.3] - 2024-05-07

### Changed

- Removed yarn.lock

## [4.0.2] - 2024-05-02

### Fixed

- Issue with extracting geo codes

### Changed

- Separated manifests for Chrome and Firefox extensions

## [4.0.1] - 2024-04-29

- Maintenance release

## [4.0.0] - 2024-04-29

### Added

- Dark mode support
- Bootstrap 5 design with Bootstrap Icons
- Readability integration for cleaner article extraction
- German language translations

### Changed

- **Breaking**: Migrated to Manifest V3
- Migrated from jQuery to vanilla JavaScript
- Migrated to Bootstrap 5
- Updated DOMPurify
- Adjustments for Firefox needed for the Manifest V3 migration
- Migrated get selection from page functionality
