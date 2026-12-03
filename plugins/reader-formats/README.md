# Reader formats (optional)

`@sypi/reader-formats` is separately installed; core neither imports nor bundles it.
It gives the model bounded, structured, read-only access to files that are not plain
text. It needs no network, no native module, no download and no capability beyond the
per-tool `tool.invoke` consent.

| Tool            | What it does                                                                                                                                                                                                                                                                                                                                                                          |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pdf.read`      | Text for a page range (`1-3,7`, default the first 10 pages, at most 50 per call), page count and document metadata.                                                                                                                                                                                                                                                                   |
| `document.read` | Clean text from a Word (`.docx`, per page break), Excel (`.xlsx`, one tab-separated block per sheet) or PowerPoint (`.pptx`, per slide in deck order) file, read in pure JavaScript from the zip without extracting it. Pages like `1-3,7`, default the first 10. Headers, footers, notes, comments and formulas are not read; dates in sheets appear as their stored serial numbers. |
| `archive.list`  | Entries of a zip, tar or tar.gz (path, size, directory flag), optionally under a prefix. At most 128 entries are returned; the full count is in `count`.                                                                                                                                                                                                                              |
| `archive.read`  | One text entry (at most 16000 bytes) read without extracting anything to disk. Binary entries are refused.                                                                                                                                                                                                                                                                            |
| `sqlite.query`  | One `SELECT`/`WITH` statement or `PRAGMA table_info(table)` against a database opened read-only, at most 128 rows. Without `sql` it lists tables, views and columns.                                                                                                                                                                                                                  |
| `json.query`    | A jq-like path over a JSON or JSON Lines file: `.a.b[0]`, `["odd key"]`, `[-1]`, `[2:5]`, `[*]`, then one of `\| length`, `\| keys`, `\| type`. `offset` pages through long results.                                                                                                                                                                                                  |

## Settings

`maxPages` (package setting, 1 to 200, default 50) caps how many PDF pages, document pages, sheets or slides one read returns; a longer range is cut and `truncated` says so. Edit it in **Settings → Package settings** for this package; it takes effect for the next call.

## The `@reader-formats` address

The package also serves the address kind `@reader-formats/<workspace path>` (the `address`
tool, read-only, same per-tool consent and workspace confinement as the tools above), so
`read` and `search` reach inside databases and archives. The runtime applies `:lines` and
`:raw` selectors to the text.

- A SQLite file: `@reader-formats/app.db` lists tables and views with their columns;
  `@reader-formats/app.db/users?limit=20&offset=40&where=age>30&order=name` pages one table
  (`limit` 1 to 1000, default 50); `@reader-formats/app.db?q=SELECT ...` runs one read-only
  statement. Same read-only connection and 8 second deadline as `sqlite.query`.
- A zip (including zip64), tar or tar.gz, found by content, so `.jar`, `.docx`, `.xlsx` and
  `.epub` work too: `@reader-formats/a.zip` lists entries, `@reader-formats/a.zip/docs/`
  lists a folder, `@reader-formats/a.zip/docs/readme.md` reads one text entry. A reply is cut at about 16 KB to fit the plugin host's limits; the cut
  names the `?offset=` that continues (an entry index for a listing, a byte for an entry).

## Result shape

Every tool returns the same object so a client can draw a card without knowing the
tool: `kind` (`pdf`, `zip`, `tar`, `tar.gz`, `sqlite`, `json`), `path` (workspace
relative), `size` (bytes), `count`, a one-line `summary`, `text`, `truncated`, and for
tables `columns`/`rows`, for archives `entries`, for PDFs and archive entries `meta`
(key/value pairs). Text is capped at 16000 characters and the whole result at 40000
bytes (the host also caps arrays at 128 items); whatever was cut sets `truncated`.

## Bounds and safety

- Paths are resolved against the workspace and followed through symlinks before the
  containment check; anything outside, absolute or `..`-escaping is refused. Only
  regular files are read.
- Size caps: PDF 50 MiB, JSON 20 MiB, SQLite 1 GiB, archives 4 GiB. Archive scans stop
  after 1 GiB of decompressed tar data, after 60 seconds, or when the call is cancelled, and a
  pax or long-name tar header over 1 MiB is refused, so a hostile archive cannot pin the process.
- PDF: pure JavaScript parser (objects, object streams, Flate/ASCIIHex/ASCII85 streams,
  ToUnicode maps). Encrypted PDFs, LZW streams and scanned images (no OCR) are not
  supported; such pages report no extractable text. Text order follows the content
  stream, so multi-column layouts may interleave.
- Zip: stored and deflated entries, zip64 included; encrypted entries are refused.
- SQLite uses `node:sqlite` (Node 22.5+); the database is opened with the read-only
  flag, only one statement is accepted, and the query runs in a child process that is killed
  after 8 seconds. If `node:sqlite` is missing the tool says so and refuses.
- Failures carry `effects: "none"`; nothing is written anywhere.

## Build and install

Build core first (`pnpm run build`), then in this directory run
`pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false`,
`pnpm run build` and `pnpm run pack`, then follow
[managed installation](../../docs/plugin-installation.md) with
`sypi-reader-formats-0.1.0.tgz`. Select each tool explicitly in the profile's plugin
tool selections; every tool has its own consent. Disabled tools add no schema or
prompt bytes to future requests.
