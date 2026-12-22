# Logs search

The plugin looks for errors in the
logs you point it at, so you and the agent can answer "what keeps failing?" without pasting log files into the
chat. It only reads: nothing is written, restarted or deleted, and secrets in log lines are hidden.

## Install

```sh
sypi --plugin install logs-search
```

Or open `/plugins` in a session, choose **Logs search**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What it adds

| Surface                    | What it does                                                                                                                                                                                                                                                                                                                                |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/logs [source] [text]`    | A panel: badges with the match counts per level, a source picker, a level filter, a table of the errors (repeats folded with a count), a button per row that shows the matching line with its context, and **Ask the agent about this error**, which puts a question about that error in the message box.                                   |
| `logs.search` (read-only)  | Searches one source or all (`source`) for `query` text or a `regex`, from `since` (30m, 2h, 1d or a date), at or above a `level`, up to `limit` rows. Repeats are grouped by their normalized message (ids, numbers, addresses and quoted values blanked) with a count and first and last seen; every row has its line and `context` lines. |
| `logs.tail` (read-only)    | Follows one source as a host job in the Jobs tray; new lines matching the optional `query`, `regex` and `level` arrive as they are written. The call returns the first lines and the job id.                                                                                                                                                |
| `logs.sources` (read-only) | The configured sources with their kind and target (and the file count of a file source).                                                                                                                                                                                                                                                    |

A call without `query` or `regex` and without `level` shows warnings and worse (`level` setting); a text search
looks at every level. Lines without a time (stack frames) count as old as the line before them.

## Sources

Sources are settings, so the model can only name them, never point the plugin at a path of its own.

| `kind`    | `target`                                              | Reads with                                                          |
| --------- | ----------------------------------------------------- | ------------------------------------------------------------------- |
| `file`    | a path or glob, relative to the workspace or absolute | the end of the newest `maxFiles` matching files (`maxBytes` in all) |
| `macos`   | a `log show` predicate, such as `process == "myapp"`  | `log show --style compact --predicate ... --last ...` (macOS only)  |
| `journal` | a systemd unit such as `nginx.service`                | `journalctl -u ... -o short-iso --since ...`                        |
| `docker`  | a container name or id                                | `docker logs --timestamps --since ...`                              |
| `podman`  | a container name or id                                | `podman logs --timestamps --since ...`                              |

Relative file targets stay inside the workspace (links followed); globs never enter `excludeFolders`
(`node_modules`, `.git`, `dist`... by default); binary files are skipped. Programs run without a shell, with a
fixed environment, and are found in `path`, `PATH` and the usual install folders. Understood line formats: ISO,
slash and syslog times, JSON lines (`time`, `level`, `msg`...), `level=warn`, bracketed and upper-case level
words, the macOS compact types, and prose such as `Unhandled exception`.

## Settings

Settings > Plugins tab > Package settings > Logs search settings; every field is optional.

| Setting                                                        | Default                                      | Meaning                                                                                                 |
| -------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `enabled`                                                      | `true`                                       | Turn the tools and the panel off without removing the plugin.                                           |
| `sources`                                                      | one `workspace` file source on `**/*.log`    | `[{name, kind, target}]`, up to 32; names are 1-32 letters, digits, `.` `_` `-`; `all` is reserved.     |
| `path`                                                         | `[]`                                         | Absolute folders searched for `docker`, `podman`, `journalctl`, `log` and `tail` first.                 |
| `excludeFolders`                                               | `node_modules .git dist build target vendor` | Folder names a glob never enters.                                                                       |
| `level`                                                        | `warn`                                       | The lowest level a call without a text shows: `any`, `debug`, `info`, `warn`, `error`, `fatal`.         |
| `since`                                                        | `1h`                                         | How far back command line sources look when a call does not say.                                        |
| `limit` / `groupRepeats` / `contextLines`                      | `30` / `true` / `2`                          | Rows in a result, whether repeats fold into one row, lines around a match.                              |
| `maxFiles` / `maxBytes` / `outputBytes` / `timeoutSeconds`     | `20` / `2000000` / `24000` / `30`            | Bounds: files read from a glob, bytes read from the end, bytes of result text, seconds a read may take. |
| `redact` / `redactPatterns`                                    | `true` / `[]`                                | Hide tokens, keys, passwords and URL credentials; more regular expressions to hide.                     |
| `hostJobs` / `followSeconds` / `maxFollowing` / `tailLines`    | `true` / `600` / `3` / `20`                  | Tails in the Jobs tray, how long one runs, how many at once, the lines it starts from.                  |
| `followPreviewSeconds`                                         | `2`                                          | Seconds `logs.tail` waits for first lines before it returns.                                            |
| `panelRows`                                                    | `15`                                         | Rows of the panel's table.                                                                              |
| `askTemplate`                                                  | `Investigate this {level} from {source} ...` | The message the ask button inserts; `{level} {message} {count} {source} {last}` are replaced.           |
| `fatalGlyph` `errorGlyph` `warnGlyph` `infoGlyph` `debugGlyph` | `◆ ● ▲ ○ ·`                                  | The glyph before a level in the table.                                                                  |

To keep the panel beside the conversation, name `logs` under _Plugins > Panels docked in a sidebar_
(`pluginViews.dockedPanels`) in the client settings.
