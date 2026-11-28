# Environment doctor (optional)

`@sypi/env-doctor` is separately installed; core neither imports nor bundles it. It checks the developer
toolchain against what the project asks for, and says how to fix the difference. It never installs
anything: it runs each program's version command (no shell) and shows commands for you to copy, or to hand to
the agent.

## What it adds

| Surface                    | What it does                                                                                                                                                                                                                                                    |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/doctor`                  | A panel: badges (ok, mismatch, missing), a table (check, wanted, installed, status, the file that asks), a choice between **Problems** and **Every check**, install commands per problem with a **Copy** button each, **Ask the agent to fix** and **Recheck**. |
| `doctor.check` (read-only) | A table for the model: `kind` summary (every check), `issues` (the problems, with a note) or `hints` (the install commands per version manager; none is run); `tool` narrows by program name, `limit` caps rows.                                                |
| first message (optional)   | With `checkOnStart`, the first message of a session runs the check and shows a notice when something is off.                                                                                                                                                    |

**Ask the agent to fix** puts a message in the composer (it needs client setting _Plugins > Buttons that fill the
message_), listing each problem with the first suggested command; you review and send it. **Copy** needs the
same setting.

## What it reads

Only the workspace root. Each source file is a separate check, so disagreeing files are shown.

| Toolchain       | Sources                                                                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| node            | `.nvmrc`, `.node-version`, `package.json` `engines.node` and `volta.node`, `.tool-versions`, `mise.toml`                                       |
| package manager | `packageManager`, `engines` and `volta` entries for npm, pnpm, yarn, bun; the lockfile when nothing declares it; `.tool-versions`, `mise.toml` |
| python          | `.python-version`, `pyproject.toml` `requires-python` and poetry's `python`, `Pipfile`, `.tool-versions`, `mise.toml`                          |
| rust            | `rust-toolchain`, `rust-toolchain.toml` `channel`, `Cargo.toml` `rust-version` (a minimum)                                                     |
| go              | `go.mod` `go` (a minimum) and `toolchain` (exact), `.tool-versions`, `mise.toml`                                                               |
| java            | `.java-version`, `.sdkmanrc`, `pom.xml`, `build.gradle(.kts)` (minimums), `.tool-versions`, `mise.toml`                                        |
| docker          | `Dockerfile`, compose files, `.devcontainer`: the CLI must exist and, with `dockerDaemon`, the daemon must answer                              |
| listed CLIs     | the `tools` setting                                                                                                                            |

A bare version is a prefix (`20` is any 20.x, `20.11.1` exactly that); `engines` ranges (`^`, `~`, `||`, `-`,
comparators) and Python specifiers (`>=3.9,<4`, `~=3.10`, `==3.11.*`) are understood. Names that cannot be
compared (`lts/*`, `stable`, `system`) only require the program to be installed. Two package managers'
lockfiles, or a lockfile that contradicts `packageManager`, is reported as a mismatch.

## Install commands

For each problem the panel shows up to `hintsShown` commands: the `manager` you chose first, then the version
managers found on this machine (mise, asdf, volta, fnm, nvm, pyenv, rustup, sdkman, corepack), then the
system's package manager (`brew` on macOS, `apt` on Linux, `winget` on Windows; `platform` overrides the
detection). A stopped Docker daemon gets the command that starts it.

## Settings

Every field is optional (profile editor, Plugins, Review package settings).

| Setting                                                           | Default        | Meaning                                                                                                   |
| ----------------------------------------------------------------- | -------------- | --------------------------------------------------------------------------------------------------------- |
| `enabled`                                                         | `true`         | Whether the panel and tool work at all.                                                                   |
| `checkOnStart`                                                    | `false`        | Check at the first message of each session and show `startNotice` when something is off.                  |
| `tools`                                                           | none           | Extra CLIs, as `jq`, `kubectl >=1.29`, `terraform ~1.5`.                                                  |
| `versionFlags`                                                    | none           | How a listed tool prints its version, as `name=flag` (default `--version`), e.g. `kubectl=version`.       |
| `skip`                                                            | none           | Groups (`node`, `package-manager`, `python`, `rust`, `go`, `java`, `docker`) or programs never checked.   |
| `path`                                                            | none           | Folders searched for programs first (plugin processes inherit no PATH).                                   |
| `dockerDaemon`, `checkLockfiles`                                  | `true`         | Ask the Docker daemon; compare lockfiles.                                                                 |
| `timeoutSeconds`, `scanSeconds`                                   | `5`, `30`      | Seconds a probe may take; a finished check is reused (Recheck and a changed setting check again at once). |
| `platform`, `manager`                                             | `auto`, `auto` | The system and version manager the commands are written for.                                              |
| `hintsShown`, `rowsShown`, `problemsShown`                        | `3`, `30`, `8` | Panel limits.                                                                                             |
| `view`                                                            | `issues`       | The panel's list: `issues` or `all`.                                                                      |
| `toolRows`                                                        | `50`           | Rows `doctor.check` returns at most.                                                                      |
| `copyLabel`, `askLabel`, `askIntro`, `rescanLabel`, `startNotice` | English        | Button and message texts (`{count}` in `startNotice`).                                                    |

Nothing runs at idle: programs are asked for their version when you open `/doctor`, press **Recheck**, the
model calls `doctor.check`, or (with `checkOnStart`) a session sends its first message, which waits for the
probes (each at most `timeoutSeconds`, all at once).

## Build

`pnpm install --force && rm -f pnpm-lock.yaml && pnpm run build && pnpm run pack`; the headless end-to-end
check is `node scripts/qualify/run.mjs env-doctor`.
