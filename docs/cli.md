# Command line

`sypi --help` prints every option; this page says what they do. Anything the command line cannot
parse stops with a one-line reason, `Try 'sypi --help' for usage.`, and exit status 2 before the
screen opens.

## Options

| Option                                                    | Does                                                                                                                                                                                    |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-h`, `--help`                                            | Prints the options and exits. Works beside any other option.                                                                                                                            |
| `-v`, `--version`                                         | Prints `sypi <version>` and exits.                                                                                                                                                      |
| `--continue [id]`                                         | Continues the session with that id, or this workspace's newest one.                                                                                                                     |
| `--resume [id]`                                           | Resumes the session with that id, or opens the session list to pick one.                                                                                                                |
| `--profile <name>`                                        | Starts a new session under a runtime profile. Cannot be combined with `--continue` or `--resume`: a session keeps its own profile.                                                      |
| `--model <model>`                                         | Starts on a model: its key, id or name, a role (`fast`, `slow`, `plan`, `vision`, `task`, `memory`, `commit`), or search words. Several matches are refused with the candidates listed. |
| `--effort <level>`                                        | Sets `low`, `medium` or `high` reasoning effort on the model in use (or on `--model`). Refused for a model without an effort control.                                                   |
| `--command-approval <mode>`                               | How commands are approved for this run; the values of `runtime.commandApproval`.                                                                                                        |
| `--tools <a,b>`                                           | Offers the agent only these tools for this run; the values of `tools.allowed` (`read`, `search`, `workspace_search`, `glob`, `edit`, `write`, `command`, `todo`, `wait`).               |
| `--append-instructions <text>`                            | Adds text after the agent's base instructions for this run; the value of `instructions.append`. The base instructions stay.                                                             |
| `--set <key=value>`                                       | Overrides one setting for this run. Repeatable.                                                                                                                                         |
| `--private`                                               | Private session for this run: sessions it starts are erased when SyPi closes (`session.private`). See [Private and offline runs](configuration.md#private-and-offline-runs).            |
| `--offline`                                               | Offline mode for this run: no plugin network access or plugin model calls, and no version check (`privacy.offline`). The conversation's model still works.                              |
| `--workspace`, `--config`, `--state-directory`, `--theme` | Where to work, which settings file to read, where to keep runtime state, which theme to use.                                                                                            |

`--continue` and `--resume` choose among sessions; `--model`, `--effort` and `--profile` need the
runtime to be attached first, so a refusal shows as a notice in the session rather than as an exit
status. The session still opens.

Each flag is also accepted as `--flag=value`. `-p`, `--mode` and the options that go with them run
without the UI; see [headless](headless.md). `sypi --help` lists them too.

## Overriding a setting for one run

`--set key=value` runs the value through the same check the settings page uses, applies it for
this process only, and never writes it to any file. A setting that cannot change while SyPi runs
is applied from the start. Unknown keys and invalid values are refused with the reason.

A setting that can widen what the agent may do (a sensitive one) is refused unless it lists `live`
among its scopes; `runtime.commandApproval` does. Choosing `approve-all` this way prints a warning
before the screen opens: no command asks first, including commands that delete or overwrite
files. Critical commands still always ask: deleting a system or home folder, wiping a disk,
force-pushing or shutting down. The agent itself still cannot change this setting.

```sh
sypi --set quit.printResume=false --command-approval auto-approve
```

## Commands

`sypi <command> --help` prints that command's usage and exits 0.

| Command                                                             | Does                                                                                                                              |
| ------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `sypi config get <key>`                                             | Prints a setting, where its value comes from, and any layer it shadows. A changed sensitive value shows as `<hidden>`.            |
| `sypi config set <key> <value> [--scope global\|project\|profile]`  | Writes a setting through the same check as the settings page (default scope `global`).                                            |
| `sypi config list [--changed] [prefix]`                             | Lists settings, or only the ones changed from their default.                                                                      |
| `sypi debug config [--all]`                                         | The changed settings (or all), masked, with their source and any file problems.                                                   |
| `sypi debug auth`                                                   | Sign-in state of every provider, without any credential.                                                                          |
| `sypi debug bundle [--out <file>]`                                  | Writes a JSON bundle (version, platform, masked settings, problems, recent logs) for a bug report.                                |
| `sypi gc [--apply]`                                                 | Lists stored files and old sessions past their keep time. Nothing is deleted until you add `--apply`.                             |
| `sypi login [provider] [--account <name>] [--model <id>]`           | Signs in to a provider from the terminal, as the sign-in sheet does.                                                              |
| `sypi logout [provider]`                                            | Signs out of a provider's accounts.                                                                                               |
| `sypi acp [--model <model>] [--profile <name>] [--workspace <dir>]` | Runs SyPi as an Agent Client Protocol server on stdin/stdout so an editor can drive it. See [Editor server](acp.md).              |
| `sypi completions bash\|zsh\|fish`                                  | Prints a completion script built from the same table as `--help`, so it always lists the options and commands this build accepts. |

`config`, `debug`, `gc`, `login` and `logout` read settings the way the app does and accept `--config
<file>` and `--workspace <dir>` with the same meaning; `debug`, `gc` and the sign-in commands also take
`--state-directory <dir>`.

A sensitive setting (`runtime.commandApproval`, `runtime.allowCommands`, `models.signInUrls`, ...)
widens what the agent may do, so `sypi config set` changes it only at a terminal, after you
confirm a prompt that names the key and the new value. Without a terminal it is refused and
nothing is written. Choosing `approve-all` prints the warning above first. Settings that are not
sensitive are written without a prompt. `runtime.commandApproval` is read when the runtime
starts, so the Settings page offers it only as a saved value; "this session only" is reachable
by `--command-approval` alone.

```sh
sypi completions zsh > "${fpath[1]}/_sypi"
sypi completions bash > ~/.local/share/bash-completion/completions/sypi
sypi completions fish > ~/.config/fish/completions/sypi.fish
```

## Cleaning up storage

`sypi gc` is a dry run: it prints how many stored files are past their retention and how many
sessions have been untouched for the cold-archive days, and changes nothing. `sypi gc --apply`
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

## Resuming after you quit

When you leave a session you wrote in, SyPi prints the command that continues it, with
`--workspace` added when the shell was not in the session's directory. Nothing is printed for an
empty or private session, or for a scripted run. Settings (Behaviour, Quit):

- `quit.printResume`: print the command on exit (default on).
- `quit.resumeLabel`: the line above the command.
