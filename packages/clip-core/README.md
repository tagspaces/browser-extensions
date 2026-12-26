# @tagspaces/clip-core

Turns the HTML of a web page into a clean HTML file or into Markdown. It is used
by the TagSpaces Web Clipper and written so that the TagSpaces app can use it too.

It works on text, so downloaded HTML is enough. It needs a DOM (`DOMParser` and
`window`, as in a browser, an Electron renderer or jsdom), but no extension,
Electron or Node API. The package is private and ships as TypeScript source.

```ts
import { toMarkdown } from '@tagspaces/clip-core';

const markdown = await toMarkdown(
  { html, url },
  { fetchImage, createdWith: 'TagSpaces', clippedAt: new Date().toISOString() },
);
```

Page text is escaped in Markdown so that it still reads as text, but Markdown
dialects differ: an app that shows it must still sanitize the rendered HTML.

Charts that a page draws as inline SVG are kept, in Markdown as embedded images.
Charts on a canvas and colors that only external style sheets set are not, nor is
text in a `<foreignObject>`, such as the labels of many Mermaid flowcharts.

User names and passwords in web addresses (`http://name:password@host/`) are left out
everywhere but in the text of the page.

## Exports

| Export                                       | What it does                                                        |
| -------------------------------------------- | ------------------------------------------------------------------- |
| `toHtml(source, options)`                    | The page as HTML without scripts, with absolute addresses           |
| `toMarkdown(source, options)`                | The same content as Markdown                                        |
| `inspectPage(source)`                        | `readable`, `title`, the page's own `tags` and `geoTag`, if any     |
| `buildFileName({ title, tags, extension })`  | A safe file name such as `title [tag1 tag2].md`                     |
| `dropExtension(name)`                        | The name without the ending of a page, an image or a document       |
| `isSafeName(name)`                           | Whether a folder can have exactly this name                          |
| `parseTags(text)`                            | Typed, comma-separated tags; single characters only if ideographs   |
| `injectFrontMatter(markdown, meta)`          | Adds `url`, `date` and `tags`, keeping values that are there        |
| `toHtmlBookmark({ title, url, … })`          | A bookmark as a small HTML file                                     |
| `extractPageTags(document)`                  | The tags a page declares about itself                               |
| `geoTagFromUrl(url)`                         | A location tag from a map address                                   |
| `largestImageUrl(img, baseUrl)`              | The largest of an image's `src` and `srcset`                        |
| `withoutLogin(address)`                      | An address without the user name and password in it                 |
| `NoContentError`                             | What `mustHaveContent: true` fails with if there is nothing to see  |
| `PageSource`, `ClipOptions`, `ContentChoice`, `PageInspection` | Types, documented in [src/types.ts](src/types.ts) |

## Moving from the app's `web-content.ts`

`htmlToCleanHtml(html, opts)` becomes `toHtml(source, options)`, and
`htmlToMarkdown(html, opts)` becomes `toMarkdown(source, options)`.

| The app's `ClipOptions` | Here                                                               |
| ----------------------- | ------------------------------------------------------------------ |
| `sourceUrl`             | `source.url`                                                       |
| `fetchImage`            | `options.fetchImage`                                               |
| `extractArticle`        | `content: 'simplified'` if true, else `content: 'full'`            |
| `embedImages`           | `embedImages` (on by default in both)                              |
| `tags` (one string)     | `tags` (an array): `tags.split(',')`, trimmed, without empty ones  |
| `scrappedOn`            | `clippedAt` (required)                                             |
| `stripStyles`           | `stripStyles`                                                      |

To keep what the app does without an option, also pass:

- `keepHead: true`, to keep the page's title and `<style>` blocks in HTML
- `maxInlineImages: 200`
- `createdWith: 'TagSpaces'` (required)
- `frontMatter: true`, for Markdown

Leaving `content` out is not the same as `extractArticle: false`: the default,
`'auto'`, takes the selection if there is one, else the article, else the page.

Instead of `isHtmlReaderable(html)`, use `inspectPage({ html, url }).readable`.
Without `source.title`, the title is read from the page's `<title>`.

Images of a `file:` page may also be loaded from `file:` addresses; those of
other pages only over `http:` and `https:`.
