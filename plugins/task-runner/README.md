# Task runner (optional)

`@sypi/task-runner` is separately installed; core neither imports nor bundles it. It finds the tasks a
project already defines, shows them in a `/tasks` panel and lets the agent (or you) run them, in the
background when they take long.

## What it adds

| Surface                  | What it does                                                                                                                                                                                                     |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/tasks [search]`        | A panel: running tasks with a Stop button, a search box, favorites, then the tasks grouped by where they are defined, each with a Run button and how it last ended (exit code, duration). The last output below. |
| `tasks.list` (read-only) | A table of the tasks: id, command, what it is, last run, favorite. `source` and `filter` narrow it.                                                                                                              |
| `tasks.run`              | Runs a task by id (or a name only one source has) with optional `args`. Waits up to `waitSeconds`; a longer task keeps running and the call returns its output so far.                                           |
| `tasks.output`           | State and latest output of a task `tasks.run` started; `waitSeconds` waits for it to end.                                                                                                                        |
| `tasks.stop`             | Stops a running task and everything it started.                                                                                                                                                                  |
| Request hook             | On the next model request, one line per task that finished in the background since the model last heard of it (`announceFinished`).                                                                              |

Results are cards: the list as a table, a run as command output (exit code, stdout, stderr, duration).

## Where tasks come from

| Source         | Found in                                                                          | Runs as                                                                                 |
| -------------- | --------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `package.json` | `scripts`                                                                         | `<pm> run <name>`; the package manager is `packageManager`, else the lockfile, else npm |
| `make`         | `Makefile`, `makefile`, `GNUmakefile`: plain targets, `##` comments describe them | `make <name>`                                                                           |
| `just`         | `justfile`: public recipes, a `#` comment above describes them                    | `just <name>`                                                                           |
| `task`         | `Taskfile.yml`/`.yaml`: tasks that are not `internal`, with their `desc`          | `task <name>`                                                                           |
| `cargo`        | `.cargo/config.toml` `[alias]`                                                    | `cargo <name>`                                                                          |
| `python`       | `pyproject.toml`: `[tool.poe.tasks]`, `[tool.pdm.scripts]`, `[tool.rye.scripts]`  | `poe <name>`, `pdm run <name>`, `rye run <name>`                                        |
| `mise`         | `mise.toml` tasks and the `mise-tasks/` folders                                   | `mise run <name>`                                                                       |

Task ids are `source:name`. A bare name works for `tasks.run` when only one source has it; otherwise the
refusal lists the ids. Nothing is installed or downloaded: a missing program is reported as "command not
found". Tasks run in the workspace with a fixed environment (not the runtime's variables; `PATH` has `node_modules/.bin`, then `path`, then the usual install folders), without a shell: `args` are
separate arguments and never interpreted.

## Consent

`tasks.list` and `tasks.output` are read-only. `tasks.run` and `tasks.stop` go through the host's ordinary
plugin approval: each call is asked about until you grant it for the session. The Run and Stop buttons in
`/tasks` are your own action and need no approval. A call that is refused before anything ran (unknown
task, too many running) comes back as a result with `refused: true` and the reason.

## Limits worth knowing

- Tasks run inside the plugin process and end when SyPi stops. Each one is also registered with the host
  (`job.register`), so it shows in the Jobs tray and the `/jobs` viewer with its output as it arrives, and
  the tray's stop reaches the task. A host that refuses the registration leaves the task as before: it
  still appears in `/tasks` and in tool results.
- The panel is redrawn when you press a button, open `/tasks`, or the agent calls a tool while it is open;
  press Refresh to see a running task's newest output.
- Output keeps the last `outputBytes` of stdout and of stderr separately, with terminal escapes removed.

## Settings

Settings > Plugins tab > Package settings > Task runner settings; every field is optional.

| Setting            | Default | Meaning                                                                                 |
| ------------------ | ------- | --------------------------------------------------------------------------------------- |
| `enabled`          | `true`  | Turn the tools off without removing the plugin.                                         |
| `favorites`        | `[]`    | Task ids or bare names listed first, in their own group.                                |
| `sources`          | all     | Which of `package.json`, `make`, `just`, `task`, `cargo`, `python`, `mise`.             |
| `packageManager`   | `auto`  | `auto`, `npm`, `pnpm`, `yarn` or `bun` for package.json scripts.                        |
| `path`             | `[]`    | Absolute folders searched for programs first (after the project's `node_modules/.bin`). |
| `waitSeconds`      | `20`    | How long `tasks.run` waits before leaving a task in the background (1-300).             |
| `timeoutSeconds`   | `900`   | A task running longer is stopped (1-3600).                                              |
| `outputBytes`      | `12000` | Bytes kept of each of stdout and stderr (1000-24000).                                   |
| `maxRunning`       | `4`     | Tasks running at once (1-16).                                                           |
| `tailLines`        | `12`    | Lines of the last output in the panel (1-60).                                           |
| `tasksShown`       | `10`    | Tasks per group in the panel (1-40).                                                    |
| `announceFinished` | `true`  | Tell the model about tasks that finished in the background.                             |
| `hostJobs`         | `true`  | List running tasks in the host's Jobs tray and `/jobs` viewer, with their output.       |

## Build and test

```sh
pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack
TMPDIR=/private/tmp pnpm exec vitest run --config vitest.base.ts --exclude ".cache/**" plugins/task-runner
node scripts/qualify/run.mjs task-runner
```
