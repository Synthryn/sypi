# Docs preview

Reads the workspace's Markdown docs like a web page, and checks their links.

## Install

```sh
sypi --plugin install docs-preview
```

Or open `/plugins` in a session, choose **Docs preview**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                       | What it does                                                                                                                                                                                                                                                          |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/reader [filter or path]`    | A panel. Without words it lists the docs (the README first, then `docs/**`) with a filter box; a document is opened by picking it. `/reader guide` opens the one document that matches, `/reader docs/guide.md#install` opens it at a heading, anything else filters. |
| `/reader check`               | The link check as a panel: totals, a table of broken links, a list to open each in the reader, and **Ask the agent to fix**.                                                                                                                                          |
| `docs.check` (read-only tool) | The same check for the model: totals and one row (file, line, link, problem) for each broken link. `path` narrows it to a document or folder, `limit` caps the rows.                                                                                                  |

## The reader

- **Rendered blocks.** Headings (with a glyph for each level), paragraphs, bullet, numbered and task lists with nesting, quotes, rules, fenced code (a highlighted code block, clipped at `codeLines`), tables (aligned columns, clipped at `tableRows`) and pictures. Front matter, comments and link definitions are not drawn; marks such as `**` and `` ` `` are removed.
- **Pictures.** A local `png`, `jpg`, `gif` or `webp` inside the workspace is drawn inline; one that is missing, too large (`maxImageKiB`), outside the workspace or switched off (`showImages`) is a line `[image: alt — why]`.
- **Contents.** A list of the headings down to `tocDepth`; picking one jumps there. **Contents** shows or hides it.
- **Pages.** A long document is paged (`blocksShown` blocks, and never more than fits the host's limits); **Next** and **Previous** move, and a progress bar shows where you are.
- **Links.** Each link in the text is followed by its number (`linkNumbers`) and listed under the page. Picking a relative link opens that document, at the heading when it has an anchor; a link to another file opens it in the editor; a broken one says why. **Back** and **Forward** walk the documents you opened, returning to the page you left. External links are only listed, each with a **Copy link N** button.

## The link check

For every document it reads: relative file paths, image paths, the letter case of a path (a case that differs breaks on a case-sensitive disk), a path that leaves the workspace, and `#anchors` against the target document's headings (GitHub-style slugs, repeated headings numbered `-1`, `-2`, and HTML `id` / `name` attributes). Code blocks and code spans are not read. Line anchors (`#L10`) are accepted. `mailto:` and similar are skipped.

**External addresses** are listed, and fetched only when `checkExternal` is on: each is asked with one `GET` through a consented destination listed under `destinations` (the palette action _Connect an HTTP API_ creates them); an address no destination covers is counted as not fetched and explained in the panel. Redirects are not followed. `404`, `410` and other `4xx`/`5xx` answers are broken links; `401`, `403`, `405`, `406`, `429` are not a verdict. At most `externalMax` distinct addresses are asked per check.

**Ask the agent to fix** puts a prompt with the broken links (`fixItems` of them) in your message, through the client's _Plugins > Buttons that fill the message_ setting; nothing is sent until you press Send.

## Settings

Settings > Plugins tab > Package settings > Docs preview settings; every field is optional.

| Setting                                                                                                                             | Default                                           | Meaning                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | -------------------------------------------------------------------------------- |
| `enabled`                                                                                                                           | `true`                                            | Turn the panel and the tool off.                                                 |
| `docRoots`                                                                                                                          | `["README.md", "docs"]`                           | Files and folders (recursive) whose Markdown files are the docs.                 |
| `extensions`                                                                                                                        | `["md", "markdown", "mdx"]`                       | Which files count as Markdown.                                                   |
| `ignore`                                                                                                                            | `node_modules`, `dist`, `build`, `vendor`, `.git` | Names (with `*`) never listed.                                                   |
| `maxFiles`, `maxFileKiB`, `scanSeconds`                                                                                             | `500`, `512`, `10`                                | How many docs, how large a doc, and how long a listing is reused.                |
| `docsShown`                                                                                                                         | `12`                                              | Documents listed at once.                                                        |
| `blocksShown`, `codeLines`, `tableRows`                                                                                             | `12`, `60`, `30`                                  | Blocks per page, code lines and table rows drawn.                                |
| `showToc`, `tocDepth`, `tocEntries`                                                                                                 | `true`, `3`, `40`                                 | Whether the contents show when a document opens, how deep, and how many entries. |
| `showImages`, `imageExtensions`, `maxImageKiB`                                                                                      | `true`, png/jpg/jpeg/gif/webp, `8192`             | Inline pictures.                                                                 |
| `linkNumbers`, `linksShown`, `externalShown`                                                                                        | `true`, `12`, `6`                                 | Numbers after links, links listed, external links listed (and copy buttons).     |
| `headingGlyphs`, `bulletGlyph`, `taskGlyphs`, `quoteGlyph`, `ruleText`                                                              | `◆ ◇ ▸ ▸ ▸ ▸`, `•`, `○ ✓`, `▎`, a line            | How headings, lists, quotes and rules are marked.                                |
| `historyMax`                                                                                                                        | `50`                                              | Steps Back and Forward remember.                                                 |
| `checkAnchors`, `checkCase`, `checkImages`                                                                                          | `true`                                            | What the check looks at.                                                         |
| `checkExternal`, `destinations`, `externalMax`, `externalSeconds`                                                                   | `false`, `[]`, `25`, `10`                         | Fetch external links through consented GET destinations.                         |
| `ignoreLinks`                                                                                                                       | `[]`                                              | Link destinations never checked (`*` matches anything).                          |
| `brokenShown`, `fixItems`, `toolRows`                                                                                               | `12`, `15`, `100`                                 | Rows in the panel, items in the fix prompt, rows the tool returns.               |
| `backLabel`, `forwardLabel`, `contentsLabel`, `allDocsLabel`, `checkLabel`, `recheckLabel`, `fixLabel`, `copyLabel`, `refreshLabel` | words                                             | The button texts (`copyLabel` has `{n}`).                                        |

Files are read only inside the workspace after links are followed; symbolic links are not followed when listing.

## Tests

Tests run from the repository root with `pnpm test --files plugins/docs-preview/test/<file>.test.ts`; see CONTRIBUTING.md.
