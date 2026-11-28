# Search and replace (optional)

`@sypi/search-replace` is separately installed; core neither imports nor bundles it. It searches the
workspace's text files and replaces what it finds, with your approval of every file's diff.

## What it adds

| Surface                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/grep [text]`            | A panel: a search field, **Regex**, **Match case** and **Whole word** toggles, a **Filters** toggle for the include and exclude glob fields (shown whenever one holds a glob), badges (matches, files, engine), a group per file with a table of line previews (the match between `«` and `»`), a choice to **Open at line** in the editor, paging through the files, and **Replace**. `/grep <text>` searches at once. |
| Replace                   | The **Replace** toggle adds a field and, per file, a diff of what would change and an **Included/Skipped** button. **Replace in selected files (N)** writes every included file through `workspace.write`: the approval dock shows each diff and every write asks. A file that changed since the search is not written.                                                                                                 |
| `search.text` (read-only) | A table for the model: the matching lines as `file`, `line`, `text`. Arguments: `query`, `regex`, `caseSensitive`, `wholeWord`, `include`, `exclude` (comma-separated globs), `limit`. The summary counts matches, lines and files and says when the search stopped early. Bounded by `toolRows`.                                                                                                                       |

## How it searches

- **Engine.** `auto` asks ripgrep (`rg`) which files may match and falls back to a built-in walker when `rg` is
  not installed or rejects the pattern (for example look-around, which ripgrep lacks); `builtin` never starts
  it; `ripgrep` fails when it is missing. Either way the lines, columns and counts come from one matcher
  (JavaScript regular expressions, line by line), so the engines agree.
- **What is searched.** Files git would not ignore: the built-in walker reads every `.gitignore` it meets
  (`!` rules, `/anchored`, `dir/`, `**`); hidden files and the names in `ignore` (`.git`, `node_modules`) are
  skipped; links are never followed; files over `maxFileKiB`, binary files (a NUL in the first 8 KB) and lines over
  `maxLineChars` (minified bundles) are skipped.
- **Globs** are in the `.gitignore` style: a name without `/` matches at any depth (`*.md`), a `/` anchors it to the
  workspace root (`src/**/*.ts`), `{a,b}` alternates, and a folder name covers everything below it.
  Separate several with commas or spaces.
- **Limits.** `maxMatches` (a search that reaches it stops and says so), `maxMatchesPerFile`, `maxEntries`
  (what the walker looks at) and `timeoutSeconds`.

## Replacing

With **Regex** off the replacement is taken as typed. With it on, `$1`, `$<name>`, `$&`, `` $` `` and `$'` work
(`$$` is a dollar). Replacements happen line by line, exactly where the preview shows them, and keep the file's
line endings. An empty match is never replaced.

Each write replaces one place in the file; a change spread over a large file is split into several writes,
last lines first, each checked against the file as the one before left it (so a large replacement can ask more
than once per file). A file whose change cannot be written (a single change too large for the host) is skipped
and named. `approvals` decides what a refusal does: `file` stops at the first refusal; `batch` plans every
included file first and a refusal skips only that file. The host asks for every write either way.

## Settings

Every field is optional (profile editor, Plugins, Review package settings).

| Setting                                                                      | Default                | Meaning                                                                  |
| ---------------------------------------------------------------------------- | ---------------------- | ------------------------------------------------------------------------ |
| `enabled`                                                                    | `true`                 | Whether the panel and tool work at all.                                  |
| `engine`                                                                     | `auto`                 | `auto`, `ripgrep` or `builtin`.                                          |
| `ignore`                                                                     | `.git`, `node_modules` | Names (with `*`) never entered.                                          |
| `includeHidden`, `respectGitignore`                                          | `false`, `true`        | Search dot files; honour `.gitignore`.                                   |
| `maxFileKiB`, `maxEntries`                                                   | `1024`, `50000`        | File size and walker limits.                                             |
| `maxMatches`, `maxMatchesPerFile`, `maxLineChars`                            | `1000`, `200`, `2000`  | Search limits.                                                           |
| `timeoutSeconds`                                                             | `10`                   | A longer search stops and says so.                                       |
| `defaultRegex`, `defaultCase`, `defaultWord`, `replaceOpen`                  | `false`                | The toggles a new panel starts with.                                     |
| `approvals`                                                                  | `file`                 | `file` or `batch` (see Replacing).                                       |
| `filesShown`, `linesShown`, `previewChars`, `diffKiB`                        | `8`, `5`, `120`, `6`   | Panel size: files a page (1-15), lines a file, preview width, diff size. |
| `highlightOpen`, `highlightClose`                                            | `«`, `»`               | The marks around a match.                                                |
| `searchLabel`, `includeLabel`, `excludeLabel`, `replaceLabel`                | English                | Field labels.                                                            |
| `regexLabel`, `caseLabel`, `wordLabel`, `filtersLabel`, `replaceToggleLabel` | English                | Toggle labels; `onText` / `offText` show their state.                    |
| `applyLabel`, `openLabel`, `prevLabel`, `nextLabel`                          | English                | Button texts.                                                            |
| `includedText`, `skippedText`                                                | `Included`, `Skipped`  | A file's replacement button.                                             |
| `toolRows`                                                                   | `50`                   | Lines `search.text` returns at most.                                     |

Nothing runs at idle: files are read when you search or the model calls `search.text`.

A panel frame has at most 128 nodes and 64 KiB, so the panel shares that out among the files on a page: a
file's rows and diff are cut to fit and say how much was left out.

## Build

`pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack`; the headless end-to-end
check is `node scripts/qualify/run.mjs search-replace`.
