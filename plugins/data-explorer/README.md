# Data explorer (optional)

`@sypi/data-explorer` is separately installed; core neither imports nor bundles it. It opens CSV, TSV, JSON,
JSON Lines and SQLite files from the workspace as a sortable, filterable table, with per-column statistics, a
JSON tree and path queries, and exports what you filtered.

## What it adds

| Surface                      | What it does                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `/data <file> [table\|path]` | A panel on the file: a **Filter** field, a **Sort by** choice and direction button, the rows as a table (typed headers, numbers right-aligned), paging through rows and columns, a **Table / Columns / Tree** view choice and **Export CSV / JSON**. A SQLite file adds a table choice; `/data file.json $.items` opens a records path of a JSON file. |
| `/data`                      | Lists the data files in the workspace (not in hidden or dependency folders) as a choice.                                                                                                                                                                                                                                                               |
| `data.query` (read-only)     | A table for the model: `file`, optional `table`, `filter`, `columns`, `sort`, `limit`. The summary counts the matching rows and says when the scan stopped early. Bounded by `toolRows`.                                                                                                                                                               |

## Reading files

- **Formats** by extension: `csv` `tsv` (separator detected: comma, tab, semicolon or pipe, or set by
  `delimiter`; quoted fields may hold separators and line breaks; the first row is the header unless `header` is
  off), `json` (an array of records; nested values show as JSON text), `jsonl` / `ndjson` (one value a line) and
  `sqlite` / `sqlite3` / `db` (opened read-only, a table or view at a time).
- **Streaming.** Every pass reads the file as a stream and keeps one row at a time: a filtered page keeps only
  that page, a sorted page keeps a window of `offset + rows` (at most `sortWindow` rows), the statistics keep
  `distinctCap` distinct values a column. A pass stops at `maxScanRows` and says so (`scan cut`, a `+` on counts).
  A JSON array over `maxJsonKiB` is streamed element by element and has no tree view.
- **Types** are inferred from the first `sampleRows` rows: `int`, `number`, `bool`, `date` (ISO), else `text`.
  Numbers compare as numbers, dates as instants. In a CSV an empty cell is null.
- Paths must stay inside the workspace; links that leave it are refused.

## Filter expressions

Conditions `column operator value` joined by `and` / `or` (`and` binds tighter):

| Operator                   | Meaning                                                |
| -------------------------- | ------------------------------------------------------ |
| `=` `!=` `>` `>=` `<` `<=` | Compare (case-insensitive text unless `caseSensitive`) |
| `~` `!~`                   | Contains / does not contain                            |
| `^=` `$=`                  | Starts / ends with                                     |
| `is null` `is not null`    | Null test                                              |

A value with spaces is quoted (`name ~ "ann lee"`); column names are matched ignoring case. Bare text
(`paris`) matches any cell. A null cell matches only `is null`. A condition that cannot be read, or an unknown
column, says what is wrong and lists the columns.

## JSON tree and path queries

The **Tree** view (JSON files up to `maxJsonKiB`) shows the node's children as a table (key, type, value);
**Open child** goes down, **Up one level** back. The **path query** field takes `$.items[*].name`, `items[0]`,
`[-1]`, `[0:3]`, `["odd key"]`, `.*`, `..id` (any depth) and filters `[?(@.price > 10)]` (`= != > >= < <= ~`, or
`[?@.flag]` for present); the matches are listed with their paths and **Open result** moves the tree there.
**Use as table** on an array makes it the table's records.

## Exporting

**Export CSV / JSON** writes the filtered rows (in the current sort) to a **new** file next to the data file
(`people.filtered.csv`, then `-2`, ...; `exportDirectory` picks a folder) through `workspace.write`: the host
shows each write and asks. The file is written in `exportChunkKiB` pieces, so a larger export asks more than
once; `exportMaxRows` and `exportMaxKiB` cap it and the panel says how many matching rows were left out. A
refusal leaves the file as far as it got and says so. JSON exports keep numbers and booleans typed.

## Settings

Every field is optional (profile editor, Plugins, Review package settings).

| Setting                                                                    | Default                                | Meaning                                                      |
| -------------------------------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------ |
| `enabled`                                                                  | `true`                                 | Whether the panel and tool work at all.                      |
| `pageRows`, `maxColumns`, `cellChars`                                      | `20`, `8`, `32`                        | Rows a page, columns shown, cell width.                      |
| `sampleRows`, `maxScanRows`, `distinctCap`, `topValues`, `sortWindow`      | `1000`, `1000000`, `1000`, `5`, `5000` | Type sample, scan, statistics and sort limits.               |
| `maxJsonKiB`, `treeRows`                                                   | `4096`, `15`                           | Largest JSON loaded for the tree; children a page.           |
| `delimiter`, `header`, `caseSensitive`, `showTypes`                        | `auto`, `true`, `false`, `true`        | CSV separator and header; text comparison; types in headers. |
| `exportMaxRows`, `exportMaxKiB`, `exportChunkKiB`, `exportDirectory`       | `5000`, `96`, `12`, empty              | Export limits, write piece size, target folder.              |
| `extensions`, `maxFiles`                                                   | data extensions, `40`                  | What the file picker lists.                                  |
| `nullText`, `ellipsis`, `ascText`, `descText`                              | `∅`, `…`, English                      | Marks and direction texts.                                   |
| `filterLabel`, `sortLabel`, `fileLabel`, `queryLabel`, `detailsLabel`, ... | English                                | Field, choice and button labels (see `src/config.ts`).       |
| `toolRows`                                                                 | `50`                                   | Rows `data.query` returns at most.                           |

Nothing runs at idle: files are read when you open, filter, page or export, or the model calls `data.query`.

A panel frame has at most 128 nodes and 64 KiB; the table shows `pageRows` rows of `maxColumns` columns of at
most `cellChars` characters, so a frame stays far below it.

## Build

`pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack`; the headless end-to-end
check is `node scripts/qualify/run.mjs data-explorer`.
