# Benchmarks (optional)

`@sypi/benchmarks` is separately installed; core neither imports nor bundles it. It runs the
benchmarks of a project, turns their output into a table (name, mean, standard deviation, operations
per second), keeps named baselines and sets a run against a baseline: the percent change of every
benchmark, regressions highlighted, and a small bar chart picture drawn locally. Nothing is downloaded
and nothing leaves the machine.

## What it adds

| Surface                     | What it does                                                                                                                                                                                                                                                                                                                                      |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/bench`                    | A panel: a box to run a suite, a box to save the latest run as a baseline, a box to compare it with one, what was found (suites, baselines) and the latest results (summary, table, chart, command output). `/bench run [suite] [--baseline name] [--save name]`, `/bench save <name>` and `/bench compare <name>` do the same from the composer. |
| `bench.run`                 | Runs `suite` (the first found when omitted), optionally sets it against `baseline` and stores it as `saveAs`. The run is a host job: it shows in the Jobs tray with its output and can be stopped there. Asks first, like any command.                                                                                                            |
| `bench.compare` (read-only) | Sets the latest run of the session (or the baseline `against`) against `baseline` without running anything.                                                                                                                                                                                                                                       |

Both tools return `summary`, `columns` and `rows` (text: name, mean, stddev, ops/s and, against a
baseline, the baseline mean, the percent change and a status), `regressions` and `improvements`
(counts), `threshold`, `baseline`, `saved`, `output` (the tail of the command's output) and `paths`
(the chart PNG, shown inline; it lives in the plugin's data folder under `charts/`). A runner that is
missing, or output the plugin cannot read, comes back as `ok: false` with the reason.

## Suites

Found automatically in the workspace:

| Suite id        | Runs                                                       | When                                                             |
| --------------- | ---------------------------------------------------------- | ---------------------------------------------------------------- |
| `custom`        | The `command` setting                                      | The setting is not empty                                         |
| `script:<name>` | `npm`, `pnpm`, `yarn` or `bun run <name>` (by lockfile)    | `package.json` has a script whose name starts with `bench`       |
| `cargo`         | `cargo bench`                                              | `Cargo.toml`                                                     |
| `go`            | `go test -run=^$ -bench=. -benchmem ./...`                 | `go.mod`                                                         |
| `pytest`        | `pytest --benchmark-only`                                  | pytest-benchmark in `pyproject.toml`, requirements, `tox.ini`... |
| `hyperfine`     | `hyperfine --warmup 1 <commands of the hyperfine setting>` | `hyperfine` is installed and the setting has commands            |

Commands run in the workspace without a shell and with a fixed environment (not the runtime's
variables; `PATH` has `node_modules/.bin`, then the `path` setting, then the usual install folders).

## Output it reads

go `-bench` lines, the built-in cargo harness (`bench: 812 ns/iter (+/- 31)`), criterion
(`time: [low mean high]`), pytest-benchmark's table, hyperfine, vitest `bench`, benchmark.js
(`ops/sec`), tinybench's `console.table`, and, for a command of your own, one JSON object per line:
`{"name": "parse", "mean": 1.5, "unit": "ms", "stddev": 0.1}` (`unit` is `ns`, `us`, `ms` or `s`;
`stddev` is optional). Runners that do not report a spread show `-`.

## Baselines and regressions

A baseline is a JSON file in the plugin's data folder (`baselines/<name>.json`); a name is up to 64
letters, digits, dots, dashes or underscores. Saving under an existing name replaces it. A benchmark whose mean is
more than `thresholdPercent` slower than the baseline is a **regression** (`▲ slower`), more than that
faster an improvement (`▼ faster`), anything between is `same`; benchmarks only in one side are `new`
or `removed`. Rows come regressions first, the worst first. The chart draws the percent change either
side of a centre line, slower in red on the right, faster in green on the left, with dashed lines at
the threshold; without a baseline it draws the mean times.

## Settings

Package settings (profile editor, Plugins, Review package settings); every one is optional.

| Setting                                          | Default             | What it does                                                                              |
| ------------------------------------------------ | ------------------- | ----------------------------------------------------------------------------------------- |
| `enabled`                                        | true                | Turns the tools and panel off.                                                            |
| `command`                                        | empty               | A benchmark command of your own: the suite `custom`.                                      |
| `hyperfine`                                      | empty               | Commands `hyperfine` times (up to 16): the suite `hyperfine`.                             |
| `thresholdPercent`                               | 5                   | Whole percent a benchmark may change before it is slower or faster (1-1000).              |
| `timeoutSeconds`                                 | 600                 | A suite still running after this is stopped.                                              |
| `maxRows`                                        | 30                  | Benchmarks in the table and the chart (1-100).                                            |
| `keepBaselines`, `keepCharts`                    | 20, 10              | Baselines and chart pictures kept; the oldest go first.                                   |
| `chart`, `chartWidth`, `barHeight`, `chartTheme` | true, 900, 18, dark | Whether to draw the chart, its width and bar height (px) and colours (`dark` or `light`). |
| `outputBytes`                                    | 2000                | Bytes of the command's output returned with a run.                                        |
| `hostJobs`                                       | true                | Whether a run shows in the Jobs tray.                                                     |
| `path`                                           | empty               | Absolute folders searched for programs first.                                             |

## Limits

Times are compared as means; there is no significance test, so choose a threshold above the noise of
the machine. Runs are not repeated by the plugin: a suite repeats as much as its own runner does. A suite's output is
read when it ends, so a run stopped halfway has no results.
