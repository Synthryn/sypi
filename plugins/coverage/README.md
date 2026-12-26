# Coverage

The plugin reads the test coverage
report your tools already write, shows which lines your tests do not run, and lets the agent write tests
for exactly those lines. It only reads: the one thing it can start is the command you configure, and that
runs as a job in the Jobs tray.

## Install

```sh
sypi --plugin install coverage
```

Or open `/plugins` in a session, choose **Coverage**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/coverage [run \| report <path> \| <file>]` | A panel: a badge with the line percentage, bars for lines, branches, functions and changed lines, a table of files (lines, percent, uncovered; sortable by most uncovered lines, lowest percentage or path), a button per file that shows its missed lines as code with a mark on each line and **Ask the agent to write tests**, and a **Changed since <base>** section with the coverage of the lines you changed. `run` starts the configured command; `report` reads a named file; a file name opens that file. |
| `coverage.report` (read-only)                | Totals, the files with the most uncovered lines (or `sort` by `percent` or `path`), each with its uncovered ranges, from the newest report in the usual places or the one `path` names; `diff` adds diff coverage. Up to `limit` files.                                                                                                                                                                                                                                                                             |
| `coverage.uncovered` (read-only)             | One file's uncovered line ranges and the source around them (`context` lines), each missed line marked, so the next test can aim at them.                                                                                                                                                                                                                                                                                                                                                                           |
| Context menu: _Show coverage for this file_  | On a file path in the transcript: runs `/coverage <path>`.                                                                                                                                                                                                                                                                                                                                                                                                                                                          |

Neither tool runs the tests. Start the command with `/coverage run` or the **Run coverage** button (it
shows in the Jobs tray with its output and can be stopped there); when it ends press **Refresh**. A panel
cannot update itself after a job ends, so the new totals appear on the next press.

## Reports

The format is found from the content, so any file name works.

| Format                           | Usually written as                | Notes                                                                                      |
| -------------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------ |
| lcov                             | `coverage/lcov.info`, `lcov.info` | Lines, branches (`BRDA`) and functions.                                                    |
| Cobertura XML                    | `coverage.xml`, `cobertura.xml`   | Lines and `condition-coverage` branches; the `<source>` folders help find the files.       |
| Istanbul `coverage-final.json`   | `coverage/coverage-final.json`    | A statement counts on the line it starts; branches and functions.                          |
| Istanbul `coverage-summary.json` | `coverage/coverage-summary.json`  | Totals only: no uncovered lines can be named. Used only when no other report exists.       |
| Go cover profile                 | `coverage.out`, `cover.out`       | Lines inside a block; a line shared by a covered and an uncovered block counts as covered. |
| coverage.py `coverage json`      | `coverage.json`                   | Executed and missing lines, branch totals.                                                 |

File names in a report from another machine (absolute paths, Go module paths, Windows paths) are matched
to workspace files by dropping leading folders. A run of uncovered lines includes the blank and comment
lines between them, so `12-18` is one range.

## Diff coverage

With `diff` on, the lines changed in the working tree (committed or not, plus untracked files) are compared
with the report: **changed lines that ran / changed lines the report measures**. The base is the merge base
with the upstream, `origin/main`, `origin/master`, `main` or `master` (first found), else `HEAD`; set
`diffBase` to a git ref to choose it. Changed files the report does not list are named, not counted.
Without git, or outside a repository, the panel and the tool say diff coverage is unavailable.

## Settings

Settings > Plugins tab > Package settings > Coverage settings; every field is optional.

| Setting                                        | Default                                                                     | Meaning                                                                                                                                                                 |
| ---------------------------------------------- | --------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `enabled`                                      | `true`                                                                      | Turn the tools and the panel off without removing the plugin.                                                                                                           |
| `reports`                                      | the usual places (see above)                                                | Workspace-relative paths looked at; the newest is read.                                                                                                                 |
| `command`                                      | `[]`                                                                        | A program and arguments (no shell) that writes a report, for example `["pnpm","exec","vitest","run","--coverage"]`.                                                     |
| `path` / `passEnv`                             | `[]` / `[]`                                                                 | Absolute folders searched for the command and git first; environment variable names the command inherits (it otherwise gets a small fixed environment, no credentials). |
| `timeoutSeconds`                               | `600`                                                                       | A command still running after this is stopped.                                                                                                                          |
| `diff` / `diffBase`                            | `true` / `auto`                                                             | Work out diff coverage; the git ref to measure against.                                                                                                                 |
| `goodPercent` / `warnPercent`                  | `80` / `50`                                                                 | At or above the first a figure reads good, at or above the second middling, below it low.                                                                               |
| `sort`                                         | `uncovered`                                                                 | The file order: `uncovered`, `percent` or `path`.                                                                                                                       |
| `reportFiles`                                  | `20`                                                                        | Files a tool result lists when the call gives no `limit`.                                                                                                               |
| `panelFiles` / `panelPicks` / `panelDiffFiles` | `12` / `8` / `8`                                                            | Rows of the file table, look-at buttons, rows of the changed-files table.                                                                                               |
| `contextLines` / `maxCodeLines`                | `2` / `80`                                                                  | Source lines around each missed range; lines the code block holds at most.                                                                                              |
| `rangeLimit` / `outputBytes`                   | `60` / `24000`                                                              | Missed ranges a result lists; bytes of result text.                                                                                                                     |
| `maxReportBytes` / `maxSourceBytes`            | `50000000` / `1000000`                                                      | Largest report and source file read.                                                                                                                                    |
| `goodGlyph` `okGlyph` `badGlyph`               | `✓ ▲ ✗`                                                                     | The glyph before a percentage in the table and badge.                                                                                                                   |
| `uncoveredMark` / `coveredMark`                | `!` / ` `                                                                   | The gutter mark of a missed line and of any other line in the code block.                                                                                               |
| `barLabel`                                     | `{name} {percent}% ({covered}/{total})`                                     | The text of a bar; `{name} {percent} {covered} {total}` are replaced.                                                                                                   |
| `askTemplate`                                  | `Write tests that cover lines {ranges} of {file} ({percent}% covered now).` | The message the ask button inserts; `{file} {ranges} {percent} {count}` are replaced.                                                                                   |

Percentages are text (`57.1`), the host takes whole numbers only; bars use covered and total counts.
To keep the panel beside the conversation, name `coverage` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.

## Limits

- Line coverage is the base measure for every format (Go's own tool counts statements; this counts lines).
- The panel does not refresh by itself when the command ends (no timers run while idle).
- The command comes only from the reviewed package settings, never from a tool call.
- The project's `node_modules/.bin` is never searched, and `git` comes from `PATH`. To run a test runner installed in the
  project, write it as a path: `["node_modules/.bin/vitest","run","--coverage"]`.
