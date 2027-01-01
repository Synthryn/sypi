# Command line

`sypi --help` prints every flag; this page says what they do.

## The rule

Every flag starts with `--`. Everything that is not a flag is the prompt:

```sh
sypi fix the failing test        # opens the screen with that prompt
sypi --model fast explain this repo
```

- A value is the next word (`--model fast`) or joined with `=` (`--model=fast`). A required value
  may not start with `--`; write `--flag=--odd` for one that does.
- A few flags take an optional value, and only in the `=` form: `--continue[=id]`,
  `--resume[=id]` and `--help[=section|flag]`. Alone, `--resume fix it` opens the session list and
  starts with the prompt "fix it".
- `--` ends the flags: every word after it is prompt text, even one starting with `--`.
- An unknown `--name` is an error with a "did you mean" hint, never prompt text. A flag given twice
  is an error unless it is repeatable. Anything the command line cannot parse stops with a one-line
  reason, `Try 'sypi --help' for usage.`, and exit status 2 before the screen opens.
- The only short flags are `-c`, `-r`, `-p`, `-e`, `-h` and `-v`.
- A switch that overrides a setting also takes `--no-<name>`: `--no-private` turns the setting off
  for this run.
- A flag marked headless is valid only with `--print` or `--mode`.

`sypi --help=<flag>` (or `=<section>`) explains one flag; `sypi --<mode> --help` prints a mode's
usage.

## Flags

Flags appear in the same sections as `sypi --help`. "Setting" is the setting the flag overrides
for this run only; nothing is written to a file.

### Session and resume

| Flag                               | Value     | Setting    | Does                                                                                                                                                                                                                   |
| ---------------------------------- | --------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-c`, `--continue[=id]`            | id        |            | Continues the session with that id, or this workspace's newest one that is neither archived nor private.                                                                                                               |
| `-r`, `--resume[=id]`, `--session` | id        |            | Resumes the session with that id, or opens the session list to pick one.                                                                                                                                               |
| `--profile <name>`                 | name      |            | Starts a new session under a runtime profile; the `SYPI_PROFILE` environment variable does the same when the flag is absent. Cannot be combined with `--continue` or `--resume`: a session keeps its own profile.      |
| `--workspace <dir>`, `--cwd`       | dir       |            | Work in this directory (default: the current one).                                                                                                                                                                     |
| `--add-dir <dir>`                  | dir       |            | Also lets the agent work in this directory for this run. Repeatable. A refused directory is reported and the run goes on.                                                                                              |
| `--fork <id>`                      | id        |            | Starts a new session as a fork of that session. Cannot be combined with `--continue`, `--resume` or `--profile`.                                                                                                       |
| `--state-directory <dir>`          | dir       |            | Keep runtime state here (default: `<home>/state`).                                                                                                                                                                     |
| `--connect <dir>`                  | dir       |            | Attaches to the runtime already serving that folder (its `runtime.sock` and `runtime-user.token`, or a relay of them), and never starts or replaces one. Paths, `--workspace` among them, are the runtime's machine's. |
| `--config-file <file>`             | file      |            | Read settings from this one file in place of the global settings layer.                                                                                                                                                |
| `--set <key=value>`                | key=value |            | Overrides one setting for this run. Repeatable. See below.                                                                                                                                                             |
| `--theme <id>`                     | id        | `theme.id` | Use this theme for this run.                                                                                                                                                                                           |

### Model and effort

| Flag                            | Value           | Setting               | Does                                                                                                                                                                       |
| ------------------------------- | --------------- | --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--model <model>`               | model           |                       | A model's key, id or name, a role (`fast`, `slow`, `plan`, `vision`, `task`, `memory`, `commit`), or search words. Several matches are refused with the candidates listed. |
| `--effort <level>`              | `none` to `max` |                       | Reasoning effort of the model in use (or of `--model`): any level that model lists. Refused for a model without an effort control.                                         |
| `--system-prompt <text\|@file>` | text or file    | `context.basePrompt`  | Replaces the agent's base instructions with this text or file.                                                                                                             |
| `--append-instructions <text>`  | text            | `instructions.append` | Adds text after the agent's base instructions, which stay. Default: empty.                                                                                                 |

### Safety and approvals

| Flag                        | Value                                       | Setting                   | Does                                                               |
| --------------------------- | ------------------------------------------- | ------------------------- | ------------------------------------------------------------------ |
| `--command-approval <mode>` | `always-ask`, `auto-approve`, `approve-all` | `runtime.commandApproval` | How commands are approved for this run. Default `always-ask`.      |
| `--allow <tool>`            | tool                                        |                           | Headless: allow this tool's approvals once in the run. Repeatable. |

### Privacy and network

| Flag                        | Setting           | Does                                                                                                                                          |
| --------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `--private`, `--no-private` | `session.private` | Sessions this run starts are erased when SyPi closes. Default off. See [Private and offline runs](configuration.md#private-and-offline-runs). |
| `--offline`, `--no-offline` | `privacy.offline` | No plugin network access or plugin model calls, and no version check. The conversation's model still works. Default off.                      |

### Plan mode

| Flag                  | Setting            | Does                                                                         |
| --------------------- | ------------------ | ---------------------------------------------------------------------------- |
| `--plan`, `--no-plan` | `planMode.startOn` | Start in plan mode, as if `/plan` were the first thing you did. Default off. |

### Output and headless

Using a screen reader: `sypi --screen-reader` talks in plain lines without drawing the screen. New
text is written once, a sentence at a time; approvals and questions are numbered choices; `/quit`
leaves. Slash commands are not available in it. For a single answer, use `sypi --print`.

`sypi --linear` runs the app itself in linear mode, with the same keys and commands: nothing is drawn,
and the focused control, new replies, tool calls, approvals and questions are written as lines.
Animations, spinners and the intro stay still. The setting `appearance.linear` and `SYTUI_LINEAR=1`
do the same. It needs a newer SyTUI than 0.1.0-alpha.1.

| Flag                               | Value    | Does                                                                                                                   |
| ---------------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------- |
| `-p`, `--print`                    |          | Runs once without the screen. The prompt words, then piped input, are the prompt.                                      |
| `--linear`                         |          | Runs the app in linear mode for a screen reader; setting `appearance.linear`.                                          |
| `--screen-reader`                  |          | Talks in plain lines without the screen, for a screen reader.                                                          |
| `--mode ndjson`                    | `ndjson` | The machine protocol on stdin and stdout.                                                                              |
| `--stream`                         |          |                                                                                                                        | With `--print`: writes each event as a JSON line, then the result. |
| `--fail-on-error`                  |          |                                                                                                                        | With `--mode ndjson`: exits 1 when the last run failed.            |
| `--json`                           |          | Headless: prints one JSON object instead of the text.                                                                  |
| `--output-schema <file>[:lenient]` | file     | Headless: checks the final `--print` answer against a JSON Schema; `format`, `$defs` and boolean branches are refused. |
| `--color`                          |          | Headless: colours the error line.                                                                                      |
| `--print-thoughts`                 |          | Headless: shows the model's reasoning (stderr, or `thinking` events).                                                  |
| `--wait-async`                     |          | Headless: stays until background jobs and the runs they start are over.                                                |
| `--max-time <seconds>`             | seconds  | Headless: stops a run that lasts longer.                                                                               |
| `--max-cost <usd>`                 | usd      | Stops the run once the session has spent this much.                                                                    |
| `--warn-cost <usd>`                | usd      | Headless: warns once when the session has spent this much.                                                             |

See [headless](headless.md).

### Tools and plugins

| Flag                                         | Value                                        | Setting                     | Does                                                                                                                                                                                                       |
| -------------------------------------------- | -------------------------------------------- | --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--tools <a,b>`                              | a,b                                          | `tools.allowed`             | Offers the agent only these tools for this run (`read`, `search`, `workspace_search`, `glob`, `edit`, `write`, `command`, `todo`, `wait`). Default: all.                                                   |
| `-e`, `--extension`, `--plugin-dir <folder>` | folder                                       | `pluginBundles.directories` | Reads plugin bundles from this folder, instead of the saved bundle folders, for this run; repeat it for more. Each bundle is listed disabled until you enable it. See [plugin bundles](plugin-bundles.md). |
| `--fixture-provider`                         |                                              |                             | Uses the built-in scripted provider (demos, tests).                                                                                                                                                        |
| `--fixture-scenario <name>`                  | `subagents`, `ask`, `tools`, `jobs`, `chain` |                             | What the scripted provider does; needs `--fixture-provider`.                                                                                                                                               |
| `--fixture <script>`                         | script                                       |                             | Runs against a scripted fixture runtime.                                                                                                                                                                   |
| `--fixture-approval <mode>`                  | `auto`, `manual`                             |                             | Whether a fixture's approvals are answered after a moment (`auto`, the default) or left to you.                                                                                                            |

### Maintenance modes

Each mode flag takes the rest of the command line as its own arguments; see [Modes](#modes).

| Flag                 | Does                                                                                                |
| -------------------- | --------------------------------------------------------------------------------------------------- |
| `--config`           | Reads and changes settings.                                                                         |
| `--completions`      | Prints shell completions.                                                                           |
| `--debug`            | Shows settings and sign-in states, or writes a bundle for a bug report.                             |
| `--login`            | Signs in to a provider.                                                                             |
| `--logout`           | Signs out of a provider.                                                                            |
| `--plugin`           | Installs, lists or removes plugins.                                                                 |
| `--doctor`           | Checks the stored sessions and reports what is wrong.                                               |
| `--gc`               | Lists stored files and old sessions past their keep time; cleans up on request.                     |
| `--credentials`      | Finds stored credentials of SyPi homes that no longer exist; removes them on request.               |
| `--uninstall`        | Lists everything SyPi stored on this machine; deletes it on request.                                |
| `--models [search]`  | Lists the models you can use, one per line.                                                         |
| `--update [--check]` | Looks for a newer SyPi and shows the upgrade command; runs it only if you answer yes at the prompt. |
| `--pack`             | Writes one session to a pack file.                                                                  |
| `--unpack`           | Imports a session from a pack file.                                                                 |
| `--import-history`   | Copies a session file of another tool into read-only history.                                       |

### Editor (ACP)

| Flag    | Does                                                                                       |
| ------- | ------------------------------------------------------------------------------------------ |
| `--acp` | Runs SyPi as an Agent Client Protocol server on stdin/stdout. See [Editor server](acp.md). |

### Info

| Flag                  | Does                                                       |
| --------------------- | ---------------------------------------------------------- |
| `-h`, `--help[=flag]` | Prints the flags and exits; `--help=<flag>` explains one.  |
| `-v`, `--version`     | Prints `<version>`; `<version> (dev <sha>)` if unreleased. |

`--continue` and `--resume` choose among sessions; `--model`, `--effort` and `--profile` need the
runtime to be attached first, so a refusal shows as a notice in the session rather than as an exit
status. The session still opens.

## Overriding a setting for one run

`--set key=value` runs the value through the same check the settings page uses, applies it for
this process only, and never writes it to any file. A setting that cannot change while SyPi runs
is applied from the start. Unknown keys and invalid values are refused with the reason.

A setting that can widen what the agent may do (a sensitive one) is refused unless it lists `live`
among its scopes; `runtime.commandApproval` does. Choosing `approve-all` this way prints a warning
before the screen opens: a command you saved a permission for runs without asking, and so does
whatever a provider's own agent asks permission for. Other commands still ask, and critical ones
always do: deleting a system or home folder, wiping a disk, force-pushing, deleting remote branches or shutting down. The agent itself still cannot change this setting.

```sh
sypi --set quit.printResume=false --command-approval auto-approve
```

## Modes

A mode flag runs one job and exits. Every word after it belongs to the mode, so flags meant for the
screen go before it, and prompt words cannot be combined with a mode. All modes except
`--completions` read settings the way the app does and accept `--config-file <file>` and
`--workspace <dir>`; those that touch runtime state also take `--state-directory <dir>`.

| Usage                                                                     | Does                                                                                                                                                          |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sypi --config get <key>`                                                 | Prints a setting, where its value comes from, and any layer it shadows. A changed sensitive value that is free text, a number or a list shows as `<hidden>`.  |
| `sypi --config set <key> <value> [--scope global\|project\|profile]`      | Writes a setting through the same check as the settings page (default scope `global`).                                                                        |
| `sypi --config list [--changed] [prefix]`                                 | Lists settings, or only the ones changed from their default.                                                                                                  |
| `sypi --debug config [--all]`                                             | The changed settings (or all), masked, with their source and any file problems.                                                                               |
| `sypi --debug auth`                                                       | Sign-in state of every provider, without any credential.                                                                                                      |
| `sypi --debug bundle [--out <file>]`                                      | Writes a JSON bundle (version, platform, masked settings, problems, recent logs) for a bug report.                                                            |
| `sypi --doctor [--fix]`                                                   | Reports the state folder's size, free space, journal damage and cut-off turns. Nothing is changed without `--fix`. See [Checking storage](#checking-storage). |
| `sypi --gc [--apply]`                                                     | Lists stored files and old sessions past their keep time. Nothing is deleted until you add `--apply`.                                                         |
| `sypi --credentials prune [--apply [--include-unlabeled]]`                | Lists keychain credentials whose SyPi home is gone. Nothing is deleted until you add `--apply`. See below.                                                    |
| `sypi --uninstall [--apply [--confirm uninstall]] [--include-workspaces]` | Lists everything SyPi stored on this machine. Nothing is deleted until you add `--apply`. See below.                                                          |
| `sypi --pack <session-id> <file>`                                         | Writes a session, and the files it read or edited, to a tar file.                                                                                             |
| `sypi --unpack <file> [--yes]`                                            | Shows what a pack holds, asks, then imports it as a new session.                                                                                              |
| `sypi --import-history [--profile <id>] <product> <file>`                 | Copies one session of another tool into read-only history ([details](import-history.md)).                                                                     |
| `sypi --login [provider] [--account <name>] [--model <id>]`               | Signs in to a provider from the terminal, as the sign-in sheet does.                                                                                          |
| `sypi --logout [provider [account]]`                                      | Signs out of a provider's accounts, or one of them.                                                                                                           |
| `sypi --plugin install <source> \| list \| remove <id>`                   | Installs (a folder, an archive or a catalog id; running it is the approval), lists or removes plugins.                                                        |
| `sypi --acp [--model <model>] [--profile <name>]`                         | Runs SyPi as an Agent Client Protocol server for an editor. See [Editor server](acp.md).                                                                      |
| `sypi --completions bash\|zsh\|fish [--install [--yes]]`                  | Prints a completion script built from the same table as `--help`, or installs it.                                                                             |

Each mode's own flags:

| Flag                   | Mode            | Does                                                                             |
| ---------------------- | --------------- | -------------------------------------------------------------------------------- |
| `--scope <scope>`      | `--config`      | `set`: which settings file to write: `global` (default), `project` or `profile`. |
| `--changed`            | `--config`      | `list`: only the settings that differ from their default.                        |
| `--all`                | `--debug`       | `config`: include settings left at their default.                                |
| `--out <file>`         | `--debug`       | `bundle`: write the bundle to this file.                                         |
| `--account <name>`     | `--login`       | Name the account to sign in to.                                                  |
| `--fix`                | `--doctor`      | Close cut-off turns and rebuild a damaged journal.                               |
| `--apply`              | `--gc`          | Delete what the dry run lists.                                                   |
| `--apply`              | `--credentials` | Delete the orphaned credentials the dry run lists.                               |
| `--include-unlabeled`  | `--credentials` | With `--apply`: also delete credentials saved before SyPi recorded their home.   |
| `--apply`              | `--uninstall`   | Delete what the dry run lists, after you type `uninstall`.                       |
| `--confirm uninstall`  | `--uninstall`   | With `--apply`: delete without the prompt, for scripts.                          |
| `--include-workspaces` | `--uninstall`   | Also delete the `.sypi` folder of each project SyPi has opened.                  |
| `--yes`                | `--unpack`      | Import without asking.                                                           |
| `--install`            | `--completions` | Write the script to the shell's completion directory.                            |
| `--yes`                | `--completions` | With `--install`: write without asking.                                          |

A mode takes its flags spaced or joined with `=` (`--out=bundle.json`, `--scope=project`), and
the global flags it accepts the same way, before the mode flag or after it
(`sypi --state-directory=/s --gc` and `sypi --gc --state-directory=/s` are the same). A flag with
an empty `=` value (`--out=`) is refused. A word that starts with `--` after `--` is a plain word
of the mode.

`sypi --<mode> --help` (or `-h`) prints that mode's usage, flags and exits 0, but only when it is
the first word after the mode flag: later it can be a value of the mode (`sypi --config set key
-h`), and the mode refuses an option it does not know (`--help` there is an unknown option).

## Sensitive settings

A sensitive setting (`runtime.commandApproval`, `runtime.allowCommands`, `models.signInUrls`, ...)
widens what the agent may do, so `sypi --config set` changes it only at a terminal, after you
confirm a prompt that names the key and the new value. Without a terminal it is refused and
nothing is written. Choosing `approve-all` prints the warning above first. Settings that are not
sensitive are written without a prompt. `runtime.commandApproval` is read when the runtime
starts, so the Settings page offers it only as a saved value; "this session only" is reachable
by `--command-approval` alone.

## Shell completions

`sypi --completions <shell>` prints the script for `bash`, `zsh` or `fish`. It is built from the
same table as `--help`, so it lists the flags this build accepts, and it completes values such as
models, profiles, sessions and themes. Inside a mode it offers only that mode's own flags and the
global flags the mode accepts (`--completions` offers only the shells, `--install` after one and
`--yes` after `--install`), and a mode flag's value completes too (`--scope`, `--out`). Values are
inserted as written, never evaluated by the shell. `--state-directory`, `--workspace` and
`--config-file` already on the line steer which sessions, profiles and models are offered; the
session list is read from the journal without opening it for writing, and nothing is offered when
it cannot be read that way. Add `--install` to write it to the usual place; SyPi asks
before writing, and `--yes` skips the question for scripts:

| Shell | Installed to                                                                    |
| ----- | ------------------------------------------------------------------------------- |
| bash  | `${XDG_DATA_HOME:-~/.local/share}/bash-completion/completions/sypi`             |
| zsh   | `~/.zfunc/_sypi`; add `fpath=(~/.zfunc $fpath)` before `compinit` in `~/.zshrc` |
| fish  | `${XDG_CONFIG_HOME:-~/.config}/fish/completions/sypi.fish`                      |

```sh
sypi --completions zsh --install
sypi --completions fish --install --yes
sypi --completions bash > ~/my-sypi-completion.bash   # just print it
```

## Examples

```sh
sypi                                              # the screen, a new session
sypi fix the failing test                         # a prompt
sypi --continue=1bd7d338 add a test               # continue a session, with a prompt
sypi --resume                                     # pick a session
sypi --model fast --effort high review the diff
sypi --print explain this repo                    # headless
git diff | sypi --print review this
sypi --config set toasts.max 7 --scope project
sypi --gc --apply
sypi --acp                                        # for an editor
sypi -- --weird prompt starting with dashes
```

## Cleaning up storage

`sypi --gc` is a dry run: it prints how many stored files are past their retention and how many
sessions have been untouched for the cold-archive days, and changes nothing. `sypi --gc --apply`
carries it out. Both refuse while the SyPi runtime for that state directory still runs (quit SyPi
and wait for it to stop first); the dry run reads a temporary copy of the journal, so it never
changes your stored sessions or queued work. A stored file whose retention record is damaged is
kept and counted in the report. What it does, and the settings that steer it (Settings, Behaviour,
Storage):

- **Stored files** (`gc.blobs`, on): removes stored originals of long tool outputs older than the
  retention (`gc.retentionDays`; 0 uses the retention saved in the original output view, 7 days
  until you change it). Pinned originals and those of queued, running or suspended work stay; the
  history and receipts stay.
- **Sessions** (`gc.archive`, on): archives, never deletes, sessions with no message for
  `gc.coldArchiveAfterDays` (default 30). Pinned sessions and sessions with unfinished work are
  skipped, and so is a session SyPi has no activity record for, since its age is unknown. Archived
  sessions stay in the library.
- **Age limit** (`gc.deleteSessionsAfterDays`, 0 = off): deletes, for good, unpinned finished
  sessions with no message for that many days, with their stored originals, saved views and request
  receipts. Plugins are not told: the checkpoints plugin keeps the prompts, file copies and context
  reports of such a session until it next runs in that folder and finds them older than its
  `maxAgeDays` (default 14). Deleting one session from the library erases those at once too.

`--apply` then compacts the journal, so the space of removed rows returns to the disk.

## Checking storage

`sypi --doctor` first prints the graphics route and colour depth of this terminal, with the variable
each was read from. It then prints the size of each part of the state folder, the free disk space,
any stale or unreadable lock and whether a runtime is running. It also checks the journal: its
integrity, its format version, turns left running by a crash and sessions this folder cannot open.
With no runtime running it reads a temporary copy; with one running it reads the journal in place,
read-only, and running turns are no fault. It exits 0 when nothing is wrong and 1 otherwise (a stale
lock counts). `sypi --doctor --fix` removes stale locks but not unreadable ones, closes the cut-off turns and replaces a
damaged journal with what can be read from it, keeping the old file beside it, as a start does. It
changes nothing while a runtime is running.

## Removing credentials of deleted homes

With the OS keychain (macOS Keychain or the Secret Service on Linux), a SyPi home's credentials
stay in the keychain after its folder is deleted, as happens with temporary homes made for tests.
`sypi --credentials prune` lists them and changes nothing; `--apply` removes them.

- **Orphaned**: SyPi records which home each credential was saved for. A credential whose home
  is gone, or whose home no longer lists it, is orphaned and `--apply` removes it.
- **Unlabeled**: credentials saved by an earlier SyPi have no record of their home, so nothing
  tells whether that home still exists. They stay unless you add `--include-unlabeled`; another
  home on this machine whose credentials are among them would then have to sign in again.
- **Kept**: the credentials of this home (`SYPI_HOME`, and the `--state-directory` given) are
  never removed, nor are those of a home whose credential list cannot be read.

With `SYPI_CREDENTIAL_STORE=file` credentials live inside each home and leave with it, so there is
nothing to prune and the command refuses.

## Uninstalling

`sypi --uninstall` lists everything SyPi stored on this machine and changes nothing.
`sypi --uninstall --apply` deletes it after you type `uninstall`; without a terminal, add
`--confirm uninstall`. It first stops an idle SyPi runtime; if one is busy, nothing is deleted.

- **Deleted**: the SyPi home (`SYPI_HOME`, else `~/.sypi`) with its sessions, history, profiles,
  memory, plugins and settings; a state folder given with `--state-directory` or left at
  `~/.local/state/sypi`; the installed shell completions; SyPi's temporary folders; clean
  child-agent git worktrees and their branches; and SyPi's saved keys in the OS keychain.
- **Left in place, and listed**: worktrees with changes or commits of their own (if one lies inside
  a folder being deleted, nothing is deleted until you deal with it), each project's `.sypi`
  folder unless you add `--include-workspaces`, ovnfs checkouts made for agents, while ovnfs is running (`ovnfs rm` removes
  them), and the `fpath=(~/.zfunc $fpath)` line in `~/.zshrc`: SyPi never edits your shell files.
- **The program itself** stays; the last lines print the `rm -rf` command for its folder.

It refuses, deleting nothing, when the home is a filesystem root, holds your home folder, the
SyPi program or a project, or lacks SyPi's layout. A relative `SYPI_HOME` is an error. Other
homes are not recorded: run it again with each `SYPI_HOME` or `--state-directory` you used.

## Losing the runtime

A window that loses its runtime, for example while the laptop slept or the line of `--connect` broke,
comes back by itself. It tries at once, then after 1, 2, 4, 8 and 15 seconds and every 30 seconds after
that, for about ten minutes. After the machine wakes it tries at once and starts over. The
conversation says when the connection was lost and when it is back, and the status line counts down to
the next try.

- F8, `/reconnect` or **Reconnect now** in the palette tries now, also after SyPi gave up.
- The window comes back in its own session, a private one in its private session. Nothing is sent
  until then, and what you typed or attached stays. A turn that was running may have been cut off.
- Your own runtime is started again when it is gone. With `--connect` SyPi only waits for it.
- A connection that is lost again within a minute counts as one more failed try, so a runtime that keeps
  dying is started after growing pauses and not for ever.
- After the runtime has refused the same credential three times SyPi stops and says so. A changed
  credential file is tried again.
- SyPi stops at once, and says why, when trying again is no use: the session cannot be opened
  here, the folder is gone or not trusted, an older SyPi is in use, or file permissions are in the way.
- You cannot change the folder with `/cd` while the runtime is not connected.

## Resuming after you quit

When you leave a session you wrote in, SyPi prints the command that continues it, with
`--workspace` added when the shell was not in the session's directory. Nothing is printed for an
empty or private session, or for a scripted run. Settings (Behaviour, Quit):

- `quit.printResume`: print the command on exit (default on).
- `quit.resumeLabel`: the line above the command.

A closed terminal (SIGHUP) or SIGTERM ends SyPi within a second, restoring the terminal when it
is still there. The runtime it started stays while any other client is attached or work is
running, and leaves about 35 seconds after the last client goes.

## Session packs

`sypi --pack <session-id> <file>` writes a session to a tar file (never over an existing one): its
messages and, unless `sessions.packIncludeFiles` is off, the workspace files it read or edited, as
they are now. A library view key (`ctrl+k`) packs the selected session into the current folder.
Credential files (`.env*`, `*.env`, SyPi's own state), anything outside the workspace and anything
that looks like a secret are left out or masked, and provider-private state and accounts never
travel. A pack is a plain tar of `manifest.json`, `session.json` and `files/`. Tool calls and their
results are kept as plain assistant text, so an imported session continues on any provider. A
relative `<file>` is taken from the folder you run `sypi` in; `sessions.packMaxMegabytes` limits
the size of the file itself, for packing and unpacking alike.

`sypi --unpack <file>` prints what the pack holds and asks `Import it? [y/N]`; anything but yes
imports nothing (`--yes` skips the question, and is required without a terminal). The messages
become a new session in your profile, with no tool or effect replayed. A pack whose session is
already here (or was imported before) becomes a fork of it, never an overwrite. The files go to an
`imports/<session-id>` folder of the state directory, never over your workspace.

## Slash commands that are off by default

`/retry` (send your last message again), `/pin` and `/unpin` (the open session), `/remove-dir <path>` and `/forget-approvals` are
hidden in the slash list. Show one with `commands.<id>.hidden=false`, for example
`commands.session.retry.hidden=false`. `/export [file]` writes the open session to one HTML page with secrets masked
(default `sypi-session-<id>.html`); `sypi --pack <id> <file>.html` does the same from a shell. `/copy` opens a list with a snippet of each reply to pick; `/copy N` copies reply N (counted from the
first reply) without the list, `/copy last` the last reply, `/copy code [N]` a code block of the last reply (OSC 52, so it
works over SSH). `/scrollback` writes the whole conversation to the terminal's normal screen, where it stays in the scrollback,
and returns to SyPi. `/open-in-editor` opens it in `$VISUAL` (else `$EDITOR`) as a temporary file that is deleted when the
editor ends; changes made there are not kept. Both are refused in a private session, and are listed only when the installed SyTUI
can hand the terminal over (not on Windows). `/scrollback` is refused in inline mode, where the conversation is in the
scrollback already. `/fast [on|off]` exists only while `models.fastCommand` is on (see Providers). `/providers` opens sign-in; `/tools` opens permissions.

A package command whose name SyPi already uses is offered as `/<package>:<name>`: with the `export`
package installed, `/export` still writes SyPi's page and `/export:export` runs the package's
(see [extensions](extensions.md)).
