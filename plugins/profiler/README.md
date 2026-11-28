# Profiler (optional)

`@sypi/profiler` is separately installed; core neither imports nor bundles it. It profiles a command with
the profilers already on your machine and shows where the time (or memory) went: a table of the top
functions, a collapsed call tree and a flame graph picture drawn locally. Nothing is downloaded and
nothing leaves the machine.

## What it adds

| Surface                    | What it does                                                                                                                                                                                                                                                                                    |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/profile`                 | A panel: a box to profile a command, a box to open a profile file, then the latest report (summary, top-functions table, flame graph, call tree, the command's output). `/profile open <file>` and `/profile run <command>` do the same from the composer; a bare `/profile <command>` runs it. |
| `profile.run`              | Runs `command` under a profiler (`kind`, inferred when omitted) and returns the report. The run is a host job: it shows in the Jobs tray with its output and can be stopped there. Asks first, like any command.                                                                                |
| `profile.read` (read-only) | Reads a profile file in the workspace and returns the same report.                                                                                                                                                                                                                              |

The result of both tools: `summary`, `unit` (`us`, `bytes` or `samples`), `total`, `columns` and `rows`
(function, self, total, self %, total %, where; values are whole numbers, percentages are text with one
decimal), `tree` (indented call tree; a chain of frames with no time of their own is one line,
`a > b > c`), `paths` (the flame graph PNG, shown inline) and `file` (the raw profile, kept in the
plugin's data folder under `runs/`).

## Profilers

| `kind`      | Runs                                                                                                                                            | Needs                           |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `node-cpu`  | The command with `NODE_OPTIONS=--cpu-prof` (any command that starts node: `node`, `npm test`, `vitest`). The busiest process's profile is used. | Node                            |
| `node-heap` | The same with `--heap-prof`; the report is bytes held per allocation site.                                                                      | Node                            |
| `python`    | `py-spy record --format raw` around the command (100 samples a second).                                                                         | py-spy (on macOS it needs root) |
| `go`        | A `go test` command with `-cpuprofile`; for another program write a pprof file and use `profile.read`.                                          | Go                              |
| `sample`    | macOS `sample` attached to the command for up to `sampleSeconds`, 1 ms interval.                                                                | macOS                           |
| `perf`      | `perf record -F 1000 -g` around the command, then `perf script`.                                                                                | perf (Linux)                    |

The kind is inferred from the program when omitted: node/npm/pnpm/yarn/bun/tsx/vitest/jest give
`node-cpu`, python gives `python`, `go` gives `go`, anything else `sample` on macOS and `perf` elsewhere.
The command is split into words with quotes honoured and run without a shell: no pipes or redirects.
It runs in the workspace with a fixed environment (not the runtime's variables; `PATH` has
`node_modules/.bin`, then `path`, then the usual install folders). A missing profiler is reported as
"not installed", and a command that wrote no profile comes back with its exit code and output.

## Files it reads

`profile.read` understands V8 `.cpuprofile` and `.heapprofile`, Go pprof (gzip or plain; CPU time or the
bytes still in use), macOS `sample` reports, `perf script` output and collapsed stacks (py-spy `raw`,
flamegraph folded). Only files in the workspace or the plugin's own data folder are read, up to
`maxFileMegabytes`.

## Settings

Package settings (profile editor, Plugins, Review package settings); every one is optional.

| Setting                                                              | Default                 | What it does                                                                                            |
| -------------------------------------------------------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------- |
| `enabled`                                                            | true                    | Turns the tools and panel off.                                                                          |
| `topFunctions`                                                       | 15                      | Rows of the top-functions table (1-50).                                                                 |
| `treeDepth`, `treeLines`, `treeMinTenths`                            | 12, 40, 10              | Call-tree depth, line count and the smallest frame shown, in tenths of a percent.                       |
| `timeoutSeconds`                                                     | 120                     | A command still running after this is stopped.                                                          |
| `sampleSeconds`                                                      | 10                      | How long macOS `sample` watches.                                                                        |
| `intervalUs`                                                         | 1000                    | Microseconds between samples of a Node CPU profile.                                                     |
| `includeIdle`                                                        | false                   | Keep Node's `(idle)` time in the totals.                                                                |
| `flame`, `flameWidth`, `flameRowHeight`, `flameMinBox`, `flameTheme` | true, 1400, 18, 2, dark | Whether to draw the picture, its width, row height, narrowest box (px) and colours (`dark` or `light`). |
| `keepRuns`                                                           | 10                      | Run folders kept in the data folder.                                                                    |
| `maxFileMegabytes`                                                   | 64                      | Largest profile file read.                                                                              |
| `outputBytes`                                                        | 2000                    | Bytes of the command's own output returned with a run.                                                  |
| `hostJobs`                                                           | true                    | Show runs in the host's Jobs tray.                                                                      |
| `path`                                                               | []                      | Absolute folders searched for profilers before the usual ones.                                          |

## Consent and cost

The plugin asks for `job.register` (the Jobs tray) and `presentation.publish` (the panel). `profile.run`
goes through the host's ordinary plugin approval; `profile.read` is read-only. The plugin adds nothing to
the prompt, makes no model calls and keeps no timer while idle. The flame graph reuses the diagrams
plugin's canvas and font code at build time, so the profiler's bundle is self-contained.

## Build

```
pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack
```
