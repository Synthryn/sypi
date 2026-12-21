# Test runner (optional)

`@synthryn/sypi-test-runner` is separately installed; core neither imports nor bundles it. It runs **your project's own
tests**, reads the result and gives it back as a tree of files, suites and tests, with each failure's message,
location and expected-against-actual diff.

## What it adds

| Surface                       | What it does                                                                                                                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `tests.run` (model tool)      | Runs all tests, one `file` (or folder), the tests whose `name` matches, or `onlyFailed` (what failed last time). The result is a card: summary, totals, the tree, the failures in detail. A run in progress is joined.   |
| `/tests`                      | The panel: the last run, its failures (message, location, diff), the command that ran, earlier runs. Buttons: **Run all tests**, **Run the N failed again**, **Run `<file>`**, **Run this test**, **Stop**, **Refresh**. |
| `/tests failed`, `/tests <x>` | Run at once: the failed tests; a file or folder if `<x>` is one in the workspace, otherwise tests whose name matches `<x>`; `all`; `stop`.                                                                               |
| Request hook                  | After a run **you** started and that did not pass, the next model request carries one instruction: the summary line and the failures. A run the model asked for needs none (it has the result).                          |

While a run goes longer than `progressSeconds` the panel appears and is refreshed every `progressSeconds` with the tests
finished so far (frameworks that report only at the end show elapsed time); a run that finishes sooner opens no panel. A command or button waits as long as the host lets it (10 s for a
command, 30 s for a button) and then leaves the run going: **Refresh** waits for the rest. The tool waits for the
whole run.

## Which framework runs

A framework is chosen by `framework` in the package settings, else by the project's files, first match wins:

| Framework            | Chosen when the project has                                                                 | Reads                         |
| -------------------- | ------------------------------------------------------------------------------------------- | ----------------------------- |
| `vitest`             | `vitest` in package.json, or `vitest.config.*`                                              | `--reporter=json` report file |
| `jest`               | `jest` in package.json (or a `jest` key), or `jest.config.*`                                | `--json` report file          |
| `node` (`node:test`) | a package.json script with `node --test`, or test files importing `node:test`               | `--test-reporter=tap`         |
| `pytest`             | `pytest.ini`, `conftest.py`, `[tool.pytest]`, `[pytest]` in tox.ini/setup.cfg, or pyproject | `--junitxml` report file      |
| `cargo`              | `Cargo.toml`                                                                                | `cargo test` output           |
| `go`                 | `go.mod`                                                                                    | `go test -json`               |

A runner is looked up in the project's `node_modules/.bin` first (`preferLocal`), then on `PATH`, then in the usual
install folders. Nothing is downloaded: a runner that is not installed is reported, not fetched. `node` runs with the
same Node the package runs on. `pytest` falls back to `python3 -m pytest`.

**Your own command.** `commands` replaces a framework's start command, for example
`{"vitest": ["pnpm", "exec", "vitest", "run"], "pytest": [".venv/bin/pytest", "-x"]}`. The package adds its
reporter flags and the filter after it. The first word is a program, not shell text: no shell is involved.

## Filters

| Asked for    | vitest / jest                               | node                  | pytest         | cargo                                              | go                              |
| ------------ | ------------------------------------------- | --------------------- | -------------- | -------------------------------------------------- | ------------------------------- |
| `file`       | the file (`--runTestsByPath` for jest)      | the file              | the file       | `tests/x.rs` is `--test x`; `src/a/b.rs` is `a::b` | the file's package              |
| `name`       | `--testNamePattern`                         | `--test-name-pattern` | `-k`           | a substring of the test path                       | `-run`                          |
| `onlyFailed` | the failed files and their exact full names | their files and names | their node ids | their exact paths (`-- --exact`)                   | their packages, top-level names |

`name` never starts with `-`, so it cannot pass an option. `file` must be a file or folder inside the workspace.

## Consent and environment

Running tests runs project code. The commands come only from your `commands`, the table above and the project's
files, never from the model's arguments; the tool asks like any package tool. Tests get a small fixed environment
(`PATH`, `HOME`, `TMPDIR`, `CI=1`, `NO_COLOR=1`), **not** the runtime's, so credentials it holds are not inherited;
list variables the tests need in `passEnv`. A run is killed with its whole process group at the timeout, on **Stop**,
and when the call is cancelled.

## Package settings

Settings > Plugins tab > Package settings > Test runner settings, as a JSON value for package `test-runner` with origin
`local:sypi-test-runner`. Every field is optional; an invalid value is refused, never guessed.

| Name               | Default | Meaning                                                                                  |
| ------------------ | ------- | ---------------------------------------------------------------------------------------- |
| `framework`        | `auto`  | `auto` or one of the six above                                                           |
| `commands`         | `{}`    | framework to start command, see above                                                    |
| `preferLocal`      | `true`  | prefer the project's `node_modules/.bin` over `PATH`                                     |
| `timeoutSeconds`   | `300`   | a run still going after this is killed, 1-900                                            |
| `maxOutputBytes`   | 4 MiB   | output kept for parsing, 64 KiB-32 MiB; a run that prints more is marked cut             |
| `reportChars`      | `2000`  | characters of failure detail in a result and in the note to the model, 200-6000          |
| `maxFailures`      | `10`    | failures described in full, 1-50; the rest are counted                                   |
| `showPassed`       | `false` | list passing tests in the tree (otherwise failed and skipped ones, and a count per file) |
| `passEnv`          | `[]`    | names of environment variables the tests may inherit                                     |
| `progressSeconds`  | `1`     | seconds between panel refreshes during a run, 1-30                                       |
| `tellModel`        | `true`  | tell the model about a failed run you started, on its next request                       |
| `panelFailures`    | `8`     | failed tests drawn in the panel, 1-30                                                    |
| `panelHistory`     | `5`     | earlier runs listed in the panel, 0-20                                                   |
| `panelDetailLines` | `8`     | lines of each failure drawn in the panel, 1-40                                           |

## Limits

- One run at a time. A different run while one goes is refused with what is running; the same run is joined.
- Output over `maxOutputBytes` is cut: results from a cut TAP, cargo or go stream are partial, and the card says so.
  vitest, jest and pytest report to a file and are not affected.
- With a `name` filter or a rerun of failures, vitest and jest report the tests they did not select as skipped.
- Durations come from the framework: `cargo test` reports none per test. Locations come from the failure's own stack
  or message (the failing assertion's line where the framework prints it, otherwise the test's own line).
- Expected-against-actual is read from messages that name both sides (chai/vitest, jest, pytest `assert a == b`, node
  assert, Rust `assert_eq!`, Go `got/want` and testify). Other failures show their message as printed.
- The last run is kept in the package's data folder, so a restart still knows what failed; earlier runs are one line.

## Build and install

```
pnpm install --offline --ignore-workspace --ignore-scripts --lockfile=false
pnpm run build && pnpm run pack
```

Review the resulting `sypi-test-runner-0.1.0.tgz` with the ordinary plugin installer.
