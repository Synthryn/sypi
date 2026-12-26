# Auto-format

After the agent edits or
writes a file it runs **your project's formatter** on that file and tells the agent what the formatter
changed, so the agent's next edit starts from the file as it now is.

## Install

```sh
sypi --plugin install auto-format
```

Or open `/plugins` in a session, choose **Auto-format**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                   | What it does                                                                                                                                                                               |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Request hooks             | Note each `edit`/`write` before it happens; on the next model request, once the change is on disk, format the files that really changed and add one instruction with the formatter's diff. |
| `/format [paths]`         | Format now: the named files, else the files the agent changed in this session, else the files git reports as changed. Shows a panel: summary, one line per file, the diff, earlier runs.   |
| `format.run` (model tool) | The same, asked by the model. The result is a card: a table of files and the formatter's diff. `paths` is optional (workspace files only). Asks on every call: it rewrites files.          |

The hooks change nothing about a request unless a formatter actually changed or failed on a file the agent
just wrote. A change that was refused or failed leaves the file as it was and is not formatted.

## Which formatter runs

1. **Your mapping** (`mapping`): the first glob that matches the file's workspace-relative path.
   `{"*.py": ["ruff", "format", "{file}"], "docs/**": []}`; `{file}` is the absolute path (appended when no
   argument has it); an empty command means never format this glob.
2. **The project's own configuration**, nearest to the file first (`detect`, on by default):

| Files                                                 | Configuration found                                                      | Command                                      |
| ----------------------------------------------------- | ------------------------------------------------------------------------ | -------------------------------------------- |
| JS/TS, JSON(C), CSS                                   | `biome.json(c)`                                                          | `biome format --write <file>`                |
| JS/TS, JSON, CSS/SCSS/LESS, HTML, Vue, Markdown, YAML | `.oxfmtrc.json(c)`                                                       | `oxfmt --write <file>`                       |
| the same                                              | `.prettierrc*`, `prettier.config.*`, or a `prettier` key in package.json | `prettier --write <file>`                    |
| Python                                                | `ruff.toml`, `.ruff.toml` or `[tool.ruff]` in pyproject.toml             | `ruff format <file>`                         |
| Python                                                | `[tool.black]` in pyproject.toml                                         | `black -q <file>`                            |
| Rust                                                  | `Cargo.toml` or `rustfmt.toml`                                           | `rustfmt --edition <from Cargo.toml> <file>` |
| Go                                                    | `go.mod` or `go.work`                                                    | `gofmt -w <file>`                            |
| C, C++, Objective-C                                   | `.clang-format`                                                          | `clang-format -i <file>`                     |

A tool is looked up on `PATH`, then in the usual install folders (`/opt/homebrew/bin`, `/usr/local/go/bin`,
`~/.cargo/bin`); the project's own `node_modules/.bin` is used only with `preferLocal: true`. Without it a detected formatter is
not started when its configuration could load code from the project, and the run says why:

- Prettier: only `.prettierrc`, `.prettierrc.json` or `.prettierrc.json5` holding a JSON object of ordinary style
  options. Script, YAML and TOML configurations, a shared config name, `plugins`, `overrides`, any other key, a
  `prettier` key in package.json and a `package.yaml` are refused.
- oxfmt: only `.oxfmtrc.json(c)` without `overrides`, `sortTailwindcss`, `svelte`, `astro` or unknown keys, and no
  `oxfmt.config.*` script.
- rustfmt: no `rust-toolchain` file that may name a folder.

Every folder from the file to the workspace root is checked. A mapping is your own command and is not checked. A file with no mapping and no
configuration, or a configured tool that is not installed, is skipped and the run says why. Nothing is downloaded.

## Consent

Formatters are programs run on your files **without a prompt for each run**; that is the point of the package. What
authorises them is your review of the package settings: the commands come only from your `mapping`, from the table
above and from the project's configuration, never from the model's arguments (`format.run` takes file paths and
nothing else; a path is checked to be a real file inside the workspace). No shell is involved: the argument list is run
as written. Each formatter gets a small fixed environment (`PATH`, `HOME`, `TMPDIR`, `CI=1`), not the runtime's, so credentials
the runtime holds are not inherited. A project's `node_modules/.bin` is code from the project, so it is off: set `preferLocal: true`
only if you trust every workspace you open. Set `enabled: false` to run only `/format` and the tool, which still ask like any
package tool.

## Package settings

Settings > Plugins tab > Package settings > Auto-format settings, as a JSON value for package `auto-format` with origin
`local:sypi-auto-format`. Every field is optional; an invalid value is refused, never guessed.

| Name             | Default                       | Meaning                                                                                                     |
| ---------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `enabled`        | `true`                        | the automatic run (the command and the tool work either way)                                                |
| `events`         | `["edit", "write"]`           | which of the agent's changes trigger a format                                                               |
| `mapping`        | `{}`                          | glob to command, see above                                                                                  |
| `detect`         | `true`                        | use the project's configuration when no mapping glob matches                                                |
| `preferLocal`    | `false`                       | trust the project: its `node_modules/.bin` before `PATH`, and configurations that run code                  |
| `ignore`         | node_modules, .git, dist, ... | globs never formatted; a name glob (`*.min.*`) matches any path segment, one with `/` matches from the root |
| `timeoutSeconds` | `4`                           | per formatter run, 1-60. The automatic run is capped at 4 s in total: a model request gives its hooks 5 s   |
| `maxFiles`       | `8`                           | files per run, 1-50; the rest are reported as skipped                                                       |
| `maxFileBytes`   | 1 MiB                         | larger files are left alone                                                                                 |
| `report`         | `diff`                        | what the model is told: `diff`, `summary` (file lines only) or `off`                                        |
| `reportChars`    | `2000`                        | characters of the diff sent to the model, 200-6000; the rest is counted, not sent                           |

## What the model is told

One instruction on the next request, only after a file changed or failed:

```
Auto-format ran after your last file changes. The files on disk may now differ from what you wrote:
- src/a.ts: reformatted by oxfmt (+3 −2)
The formatter's changes to your version:
diff --git a/src/a.ts b/src/a.ts
...
Base your next edit on this formatted version; read the file again if your planned change touches these lines.
```

The note rides that one request only. A formatter that fails (syntax error) is named with its first line of complaint
and no diff. Files of a child run are formatted at that run's own next request.

## Limits

- The automatic run formats a file after the model's change, so the request that made the change sees the unformatted
  file in its own tool result; the following request has the note.
- `/format` paths are separated by spaces, so a path with a space needs the model tool.
- State (what is waiting to be formatted, the recent runs shown in the panel) is in memory and ends with the plugin process.
