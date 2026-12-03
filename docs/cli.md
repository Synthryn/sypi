# Command line

`sypi --help` prints every option; this page says what they do. Anything the command line cannot
parse stops with a one-line reason, `Try 'sypi --help' for usage.`, and exit status 2 before the
screen opens.

## Options

| Option                                                    | Does                                                                                                                                                                |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-h`, `--help`                                            | Prints the options and exits. Works beside any other option.                                                                                                        |
| `-v`, `--version`                                         | Prints `sypi <version>` and exits.                                                                                                                                  |
| `--continue [id]`                                         | Continues the session with that id, or this workspace's newest one.                                                                                                 |
| `--resume [id]`                                           | Resumes the session with that id, or opens the session list to pick one.                                                                                            |
| `--profile <name>`                                        | Starts a new session under a runtime profile. Cannot be combined with `--continue` or `--resume`: a session keeps its own profile.                                  |
| `--model <model>`                                         | Starts on a model: its key, id or name, a role (`fast`, `slow`, `plan`, `vision`, `task`), or search words. Several matches are refused with the candidates listed. |
| `--effort <level>`                                        | Sets `low`, `medium` or `high` reasoning effort on the model in use (or on `--model`). Refused for a model without an effort control.                               |
| `--command-approval <mode>`                               | How commands are approved for this run; the values of `runtime.commandApproval`.                                                                                    |
| `--set <key=value>`                                       | Overrides one setting for this run. Repeatable.                                                                                                                     |
| `--workspace`, `--config`, `--state-directory`, `--theme` | Where to work, which settings file to read, where to keep runtime state, which theme to use.                                                                        |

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
before the screen opens: commands run without asking first, and dangerous commands are still
always asked about. The agent itself still cannot change this setting.

```sh
sypi --set quit.printResume=false --command-approval auto-approve
```

## Commands

`sypi completions bash|zsh|fish` prints a completion script built from the same table as
`--help`, so it always lists the options this build accepts.

```sh
sypi completions zsh > "${fpath[1]}/_sypi"
sypi completions bash > ~/.local/share/bash-completion/completions/sypi
sypi completions fish > ~/.config/fish/completions/sypi.fish
```

## Resuming after you quit

When you leave a session you wrote in, SyPi prints the command that continues it, with
`--workspace` added when the shell was not in the session's directory. Nothing is printed for an
empty or private session, or for a scripted run. Settings (Behaviour, Quit):

- `quit.printResume`: print the command on exit (default on).
- `quit.resumeLabel`: the line above the command.
