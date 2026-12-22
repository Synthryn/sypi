# Task runner

The plugin finds the tasks a
project already defines, shows them in a `/tasks` panel and lets the agent (or you) run them, in the
background when they take long.

## Install

```sh
sypi --plugin install task-runner
```

Or open `/plugins` in a session, choose **Task runner**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                  | What it does                                                                                                                                                                                                                                                                             |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/tasks [search]`        | A panel: running tasks with a Stop button, a search box, favorites, then the tasks grouped by where they are defined, each with a Run button and how it last ended (exit code, duration). The last output below.                                                                         |
| `tasks.list` (read-only) | A table of the tasks: id, command, what it is, last run, favorite. `source` and `filter` narrow it.                                                                                                                                                                                      |
| `tasks.run`              | Runs a task by id (or a name only one source has) with optional `args`. Waits up to `waitSeconds`; a longer task keeps running and the call returns its output so far. `readyLog` (a regex on its output) or `readyPort` (a local port) returns as soon as a server is up, with `ready`. |
| `tasks.output`           | State and latest output of a task `tasks.run` started, or of a service by name from any session; `waitSeconds` waits for it to end.                                                                                                                                                      |
| `tasks.stop`             | Stops a running task, or a service by name, and everything it started.                                                                                                                                                                                                                   |
| `tasks.services`         | Lists the services (read-only).                                                                                                                                                                                                                                                          |
| `tasks.service`          | `action` `name` makes a running task a service, `attach` shows a service in this session's Jobs tray with its output so far, `restart` stops and starts it again.                                                                                                                        |
| Request hook             | On the next model request, one line per task that finished in the background since the model last heard of it (`announceFinished`).                                                                                                                                                      |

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

Settings > Plugins tab > Package settings > Task runner settings; every field is optional. `favorites`, `sources` and `path` are lists, which the settings form cannot edit: set them in `<state>/task-runner.json` (the package settings file); the form leaves them as they are.

| Setting            | Default | Meaning                                                                                                     |
| ------------------ | ------- | ----------------------------------------------------------------------------------------------------------- |
| `enabled`          | `true`  | Turn the tools off without removing the plugin.                                                             |
| `favorites`        | `[]`    | Task ids or bare names listed first, in their own group.                                                    |
| `sources`          | all     | Which of `package.json`, `make`, `just`, `task`, `cargo`, `python`, `mise`.                                 |
| `packageManager`   | `auto`  | `auto`, `npm`, `pnpm`, `yarn` or `bun` for package.json scripts.                                            |
| `path`             | `[]`    | Absolute folders searched for programs first (after the project's `node_modules/.bin`).                     |
| `waitSeconds`      | `20`    | How long `tasks.run` waits before leaving a task in the background (1-300).                                 |
| `timeoutSeconds`   | `900`   | A task running longer is stopped (1-3600).                                                                  |
| `outputBytes`      | `12000` | Bytes kept of each of stdout and stderr (1000-24000).                                                       |
| `maxRunning`       | `4`     | Tasks running at once (1-16).                                                                               |
| `tailLines`        | `12`    | Lines of the last output in the panel (1-60).                                                               |
| `tasksShown`       | `10`    | Tasks per group in the panel (1-40).                                                                        |
| `announceFinished` | `true`  | Tell the model about tasks that finished in the background.                                                 |
| `services`         | `true`  | Allow naming a running task a service (`tasks.service`, or the panel's "Keep running as a service" button). |
| `maxServices`      | `4`     | Services running at once, 1 to 8; they count against `maxRunning`.                                          |
| `endWithSession`   | `true`  | Stop a session's tasks that are not services when its last client leaves it.                                |
| `hostJobs`         | `true`  | List running tasks in the host's Jobs tray and `/jobs` viewer, with their output.                           |

## Tests

Tests run from the repository root with `pnpm test --files plugins/task-runner/test/<file>.test.ts`; see CONTRIBUTING.md.

## Services

A service is a running task given a name. It has no timeout, is not stopped when its session is left, and is listed
(`tasks.services`) and reachable by name from any session: read its output, attach it to the Jobs tray, restart it, or
stop it. It lives until it is stopped or the runtime (or this plugin) ends, when its whole process group is killed.
Stopping always kills the process group, including children that ignore the stop signal.

Limit: leaving a session is seen from the host's attach and detach events; a session whose attach happened before the
plugin started is not ended. If the plugin process itself is killed outright, its children are not.
