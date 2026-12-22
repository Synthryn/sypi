# Code kernels

Run Python or JavaScript cells from SyPi in a kernel that keeps its variables between cells, like a notebook.

- **Tools** (each separately consented by the host): `eval.run`, `eval.reset`.
- **`/eval` panel**: which kernels run (version, pid, cells, last duration, uptime), the recent cells, a Reset button per kernel and the limits in force.

Nothing is downloaded. Python is the system `python3` (searched on `PATH`, then `/usr/local/bin:/usr/bin:/bin:/opt/homebrew/bin:/snap/bin`); JavaScript is the Node that runs the plugin itself. Either can be pointed elsewhere in the package settings. Without a `python3` the call is refused and says so.

## Install

```sh
sypi --plugin install eval-kernel
```

Or open `/plugins` in a session, choose **Code kernels**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Consent

This is not a sandbox. A cell runs with your full OS access: it can read and write your files, start programs and use the network. So `eval.run` asks on every call (`consent.everyCall`): the approval shows the call's arguments, which is the language and the full code, and offers no "for the session" or saved grant, so no later cell runs unseen. Reset and the panel never run code.

## eval.run

| Input            | Meaning                                                                                  |
| ---------------- | ---------------------------------------------------------------------------------------- |
| `language`       | `python` or `javascript`                                                                 |
| `code`           | one cell, up to 40000 characters                                                         |
| `timeoutSeconds` | optional, 1 to 600; never above `maxTimeoutSeconds` or what is left of the call's budget |

Each session has its own Python and JavaScript kernel, started by the first cell of that language.

The result is shaped like a reader result so the card draws it as a table with the output below it: `type` (the language), `ok`, `summary` (one line: what ran, how long, what failed, what was lost), `text` (stdout, then values and extra tables, then `[stderr]`, then the traceback), `columns` and `rows` (the first table), `paths` (saved PNG files), `cell`, `durationMs` and the flags `timedOut`, `truncated`, `refused`.

What a cell can show:

- **Text**: whatever it prints, and the value of its last expression (Python and JavaScript both, like a REPL).
- **JSON**: `display(value)` of a dict/list/object prints it indented.
- **Tables**: a list of records (dicts, objects), a list of lists, or a pandas DataFrame becomes columns and rows, up to `maxRows` by `maxColumns`, each cell up to `maxCellChars`. The summary says how many rows were cut. Further tables in the same cell appear as aligned text.
- **Images**: `display(png_bytes)` (Python `bytes`, JavaScript `Buffer` with a PNG header), a figure with `savefig`, or any object with `_repr_png_`. Open matplotlib figures are captured after every cell (`MPLBACKEND=Agg`). Each PNG is saved to `<outputDirectory>/<language>-c<cell>-<id>-<n>.png` in the workspace (never overwriting) and listed in `paths`, which SyPi draws inline. Only PNG, up to `maxImageBytes` each and `maxImages` per cell.
- **Errors**: a raised error is a normal result with `ok: false` and the traceback; the kernel and its variables survive.

JavaScript cells run in one shared context with `require`, `fetch`, `console`, `process` and `Buffer`. Redeclaring a top-level `const` or `let` from an earlier cell is an error (use `var`, or assign), and there is no top-level `await`: end the cell with an async function's call and its promise is awaited.

### Limits

- **Time**: a cell past its limit is interrupted. Python receives `KeyboardInterrupt` and keeps its variables; JavaScript cannot be interrupted, so its kernel is stopped and the next cell starts empty. A kernel that does not stop is killed. The summary says which happened.
- **Dead kernels** (exit, crash, out of memory, cancel): the call reports that variables are gone, and the next cell says why its kernel is new.
- **Output**: stdout and stderr are each cut at `maxOutputBytes`; the summary says how many bytes were dropped. Everything that leaves the plugin is cut to one 64 KiB host frame.
- **Call budget**: a tool call lives inside the host's tool deadline (60 s unless the host gives this package more); the cell limit is clamped to what is left of it.
- **Environment**: the kernel gets `PATH`, `HOME`, `TMPDIR` and a few fixed variables, not the runtime's environment, so credentials the runtime holds are not inherited. Its working directory is the workspace, standard input is closed and standard output of child processes is captured with the cell.

## Bridges: tools, agents and models from a cell

Off by default. With `bridges` on, a cell can call, in Python (JavaScript the same, awaited inside an async function):

- `tool.<name>(...)` or `tool["name"](...)`: runs one of the session's tools with the arguments you pass (keywords or one dict). It goes through the normal nested-tool path, so it needs the same grants and approvals as the model's own call; a cell never gets more than the session has and cannot grant itself anything. A denied call raises `BridgeError`.
- `sh(command, timeout=None)`, `read(path, offset=0, limit=None)`, `write(path, content, revision=None)`, `output(job, stream=None)` and `wait(jobs=None, timeout=None, until=None)` (JavaScript: options object after the positional arguments): thin wrappers over `tool.command` (`/bin/sh -c`), `read` (byte window), `write` (creates; pass a revision from `read` to replace), `read` of `@jobs/<id>` and `wait`. They are tool calls, so `bridgeTools`, the call limit and the approvals apply exactly as for `tool.<name>()`.
- `agent(prompt, role=None)` and `workpool(prompts)`: run subagents (the package's `worker` role) and return their text; `workpool` runs the prompts at most `bridgeConcurrency` at a time.
- `completion(prompt, role=None)`: one background model call, returns text.
- `judge(question, subject)` returns `{verdict, reason}`; `judge_batch(items)` does it for many.

Each toggle (`bridgeTools`, `bridgeAgents`, `bridgeJudge`, `bridgeCompletion`) can be turned off, `bridgeMaxCalls` caps calls per cell and `bridgeConcurrency` the calls in flight. Agent, judge and completion calls use your models: each cell's summary ends with a `Bridges:` line (calls, tokens and cost for the cell and the session). Agents' own model use is counted as their runs.

`eval.run` with `background: true` returns a handle at once and keeps running after the call ends (it shows in the Jobs tray, and stopping it stops the kernel); read it with `eval.result`. A background cell has no bridges, because the call that would admit them has ended.

## eval.reset

`language` optional. Stops that kernel (or both) and discards its variables. Also the **Reset** buttons in `/eval`.

## Package settings

Settings > Plugins tab > Package settings > Code kernels settings, as a JSON value for package `eval-kernel` with origin `local:sypi-eval-kernel`. Every field is optional:

| Name                                                             | Default      | Meaning                                                                                                    |
| ---------------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------- |
| `python`                                                         | `python3`    | interpreter path or command name; empty for the default                                                    |
| `node`                                                           | plugin's own | interpreter path or command name                                                                           |
| `envPassthroughNames`, `envPassthroughPrefixes`                  | empty        | your environment variables kernels receive, comma-separated names or prefixes; read when the plugin starts |
| `timeoutSeconds`                                                 | 30           | default limit per cell, 1-600                                                                              |
| `maxTimeoutSeconds`                                              | 300          | ceiling for a requested `timeoutSeconds`, 1-600                                                            |
| `maxOutputBytes`                                                 | 16000        | stdout and stderr bytes kept, each, 1000-20000                                                             |
| `maxRows`                                                        | 50           | table rows returned, 1-500                                                                                 |
| `maxColumns`                                                     | 20           | table columns returned, 1-64                                                                               |
| `bridges`                                                        | false        | let cells call tools, agents and models (see Bridges)                                                      |
| `bridgeTools`, `bridgeAgents`, `bridgeJudge`, `bridgeCompletion` | true         | per-bridge switches, used when `bridges` is on                                                             |
| `bridgeMaxCalls`                                                 | 20           | bridge calls per cell, 1-200                                                                               |
| `bridgeConcurrency`                                              | 3            | bridge calls at once, 1-8                                                                                  |
| `maxCellChars`                                                   | 200          | characters kept of a table cell, 10-400                                                                    |
| `outputDirectory`                                                | `.sypi/eval` | workspace-relative folder for PNG results (no `..`, no links out)                                          |
| `maxImageBytes`                                                  | 8 MiB        | largest saved image                                                                                        |
| `maxImages`                                                      | 8            | images kept per cell, 1-16                                                                                 |
| `idleMinutes`                                                    | 30           | a kernel unused this long is stopped; 0 keeps kernels until reset                                          |

An invalid value refuses the call before any code runs.

## Lifetime

Kernels belong to the plugin process. They end when the plugin shuts down, is uninstalled or its runtime stops. Kernels stay in the plugin's process group, so the runtime's reaping of a dead runtime's plugin groups removes them even after a crash, and a kernel also exits when it sees its parent go (a closed channel, or a changed parent pid while a cell runs). Code that starts its own detached daemons is outside this.
