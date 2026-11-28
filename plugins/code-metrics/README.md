# Code metrics (optional)

`@sypi/code-metrics` is separately installed; core neither imports nor bundles it. It measures the workspace
from source and git history, without running any code: lines of code, comments and blanks by language,
a cyclomatic complexity estimate for every function, how much each file changed lately, and the hotspots
where both are high, which is where a refactor pays most. Nothing is downloaded and nothing leaves the machine.

## What it measures

| Measure       | How                                                                                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Lines         | Per file and language: code, comment and blank lines. A line with code and a comment is code. Python docstrings that start a line count as comments. 21 languages (see `languages`).         |
| Complexity    | TypeScript/JavaScript, Python, Go and Rust: one path per function plus one for each `if`, `for`, `while`, `case`/match arm, `catch`/`except`, `&&`, `                                        |     | ` (`and`/`or`), `??` and ternary. Nested named functions are counted on their own. |
| Churn         | `git log` over the window (`churnDays`, default 90): commits that touched each file and lines added plus deleted. Merges are skipped, renames are not followed.                              |
| Hotspot score | A file's complexity (`max`: its worst function, or `total`: the sum) times its churn (`commits` or `lines`). Without git history churn counts as 1, so files are ranked by complexity alone. |

This is a tokenizer, not a compiler. Strings, template literals, regular expressions and comments are skipped
correctly for the four languages, but a few things are approximations: a callback or arrow function that is not
bound to a name belongs to the function around it, a `?` before `,` or `)` is taken as an optional marker,
anything between `${` and `}` in a template is ignored, and `||` in Rust counts only after a value (so closures
`|| x` are not counted). Treat the numbers as a ranking, not an audit.

## What it adds

| Surface         | What it does                                                                                                                                                                                                                                                                                                                  |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/metrics`      | A panel: summary badges, a bar chart picture, the hotspot table, the language breakdown and one file's detail. `/metrics [file] [lang:<id>] [<days>]` sets the file, the language and the churn window from the message; with no file the hottest one is shown.                                                               |
| `metrics.query` | Read-only. `view`: `overview` (default), `hotspots`, `complexity` (most complex functions), `churn` (most changed files) or `languages`; `file` (a path, or the end of a unique one) for that file's functions with line numbers; `language` (an id), `days` (the window) and `limit`. The answer always fits one host frame. |

## The panel

- **Summary** badges: files, lines of code, comment share, functions, highest complexity (green, amber or red
  by `warnAt` and `dangerAt`), hotspots, the churn window, and warnings when the listing stopped at `maxFiles`
  or files were skipped.
- **The chart** is a PNG drawn locally with the diagrams plugin's canvas and written to the plugin's data
  folder under `charts/`. Choose _Hotspots_ (score per file), _Languages_ (code lines) or _Complex functions_.
  A client that cannot show pictures, or `image: false`, gets a table of the same bars.
- **Hotspots** and **Languages** are tables. **Pick a hotspot**, type a file, or choose a language and a window
  (7, 30, 90, 180, 365 days or your setting) to change what is shown.
- **The file** shows its numbers, its functions sorted by complexity with their lines, and buttons: _Open in the
  editor_, _Open `<function>` at line `<n>`_ for the worst `openButtons` functions, _Ask the agent to refactor
  this_ (puts a prepared request in the message, nothing is sent) and _Copy path_.

## Package settings

Set under Plugins → Review package settings; every field is optional.

| Setting                                                      | Meaning                                                                                                  | Default                                                                                 |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `enabled`                                                    | Whether the tool and the panel work                                                                      | `true`                                                                                  |
| `languages`                                                  | Language ids measured: `ts js py go rs java kt c cpp cs swift php rb sh css scss html sql lua yaml toml` | all                                                                                     |
| `include` `exclude`                                          | Globs (`*`, `**`, `?`) on workspace paths; empty `include` is every file                                 | none; `node_modules`, `dist`, `build`, `vendor`, `target`, `.venv`, `*.min.*`, `*.d.ts` |
| `maxFiles` `maxFileKiB`                                      | Files measured (100-50000) and the size past which one is skipped                                        | 5000 512                                                                                |
| `churnDays` `maxCommits`                                     | The git window in days (1-3650) and the most commits read from it                                        | 90 5000                                                                                 |
| `complexity` `churn`                                         | Score basis: `max` or `total`; `commits` or `lines`                                                      | `max` `commits`                                                                         |
| `warnAt` `dangerAt`                                          | Complexity shown as a warning and as a problem                                                           | 10 20                                                                                   |
| `topRows` `languageRows` `functionRows` `listRows`           | Rows of the hotspot, language and function tables, and the most a tool answer lists                      | 10 12 15 100                                                                            |
| `openButtons`                                                | "Open at line" buttons for a file's most complex functions (0-8)                                         | 3                                                                                       |
| `chart` `image` `chartRows` `chartWidth` `rowHeight` `theme` | The chart the panel opens with; draw a picture; bars; pixels; `dark` or `light`                          | `hotspots` `true` 10 560 30 `dark`                                                      |
| `okColor` `warnColor` `dangerColor` `languageColor`          | Bar colours (`#rrggbb`)                                                                                  | green, amber, red, blue                                                                 |
| `keepImages`                                                 | Pictures kept in the data folder; the oldest go first (1-20)                                             | 4                                                                                       |
| `refactorPrompt` `refactorLabel`                             | The prepared request (`{file}` `{function}` `{line}` `{complexity}`) and its button                      | see the panel                                                                           |
| `openFileLabel` `openFunctionLabel` `copyLabel`              | Button texts (`{function}` and `{line}` are filled in)                                                   | see the panel                                                                           |

## Safety

- Read-only: source files are read as text and tokenized; no file is executed, imported or written (apart from
  the pictures in the plugin's data folder). Links are not followed in a plain walk, files over `maxFileKiB`
  are skipped, binary files are recognised and skipped, and `git` runs with a fixed argv and no optional locks.
- A file is read again only when its size or modification time changed; the churn is read again when `HEAD`,
  the window or the hour changes. No timers run at idle: the panel redraws when you act.

## Build and install

```sh
cd plugins/code-metrics
pnpm install --force && rm -f pnpm-lock.yaml
pnpm run build
pnpm run pack
```

In SyPi's plugin manager review and approve `sypi-code-metrics-0.1.0.tgz` and its SHA-256 digest. Enable the
tool for a profile; installation is not a permission grant. Requires Node 22.23.2; `git` on `PATH` is used
when present.
