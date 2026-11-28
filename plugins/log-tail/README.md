# Log tail (optional)

`@sypi/log-tail` is separately installed; core neither imports nor bundles it. It follows log files, or the
output of a command, live, so you and the agent can watch what a service is doing without pasting logs into the
chat. It reads only: the files are never written, and secrets in lines are hidden.

## What it adds

| Surface                 | What it does                                                                                                                                                                                                                                          |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/tail <file ...>`      | Follows one or more log files (relative to the workspace, or absolute) as one timeline, each as a host job in the Jobs tray. Starts from the last `initialLines` lines; new lines are read as the files change.                                       |
| `/tail <command>`       | Follows a command's output (both streams) as a host job, for example `/tail docker logs -f web`. Turn it off with `allowCommands`. It ends with the command, or after `commandSeconds`.                                                               |
| `/tail`                 | The panel: badges with the line count per level, a button per level that shows or hides it, filter presets, Pause/Resume, the latest lines as a table (levels coloured by their glyph), and a button per line that shows it with the lines around it. |
| `/tail filter <text>`   | Keeps only lines containing the text (any case). `/tail filter` alone clears it. `/tail regex <pattern>` filters by a regular expression.                                                                                                             |
| `/tail pause`, `resume` | Pause freezes what the panel shows while the tail keeps collecting (the badge counts what is new); Resume catches up. `/tail stop [id]` ends a tail (the Jobs tray does too).                                                                         |
| Ask the agent           | A picked line has **Ask the agent about this line**: it puts a question in the message box with the line and `askContext` lines around it (the `askTemplate` setting says how it reads).                                                              |
| Bookmarks               | **Bookmark this line** keeps a line (up to `bookmarkLimit`) even after it has rolled out of the buffer; **Show bookmarks only** lists them.                                                                                                           |
| `tail.read` (read-only) | The latest `lines` lines of a running tail (its id, label or file name; the newest running tail when `source` is left out) or of a log file in the workspace, optionally only those containing `filter`. Lines come with their numbers for a tail.    |

Levels are detected in the usual shapes: `ERROR`/`WARN`/`INFO`/`DEBUG`, `[warn]`, `level=info`, `Error: ...`,
JSON fields (`level`, `severity`, numeric levels). A JSON line is shown as time, level, message and its other
fields as `key=value` (`prettyJson`). A stack frame or wrapped line takes the level of the line before it.

## How files are followed

No timer runs while a file is quiet. The file's own change events say when bytes arrive or the file moves, and
new bytes are read from where the last read ended. A file that is **rotated** (moved away and a new one created)
is finished first, then the new one is read from its start. A file that is **truncated** is read again from its
start. While a file is missing, or a platform cannot watch it, its status is looked at every `pollMs` until it
can be watched again. A tail that is stopped closes its watchers.

Known limit: a file truncated and refilled past its old length between two events is not noticed.

## What the model may read

`tail.read` reads running tails, and files inside the workspace (symbolic links are resolved first) whose name
matches `readNames` (`*.log`, `*.out`, ...) or that sit in a folder named in `readFolders` (`log`, `logs`). It
cannot start a tail or run a command; only you can, with `/tail`.

## Settings

| Setting                                  | Meaning                                                                           |
| ---------------------------------------- | --------------------------------------------------------------------------------- |
| `enabled`, `hostJobs`                    | Turn the plugin off; list tails in the Jobs tray (off: they run, unlisted).       |
| `maxFollowing`                           | Tails running at once (1-8).                                                      |
| `initialLines`, `bufferLines`            | Lines a tail starts from, and keeps for the panel and the model.                  |
| `maxLineChars`, `panelRows`              | Characters kept of a line; lines in the table (1-30).                             |
| `contextLines`, `askContext`, `askBytes` | Lines around a picked line in the panel and in the question; the question's size. |
| `askTemplate`                            | `{level} {source} {n} {message} {context}` are replaced.                          |
| `levels`                                 | Levels the panel shows when it opens (`fatal error warn info debug other`).       |
| `filters`                                | Up to 8 filter buttons: `{name, pattern, regex}`.                                 |
| `bookmarkLimit`                          | Bookmarks kept per tail.                                                          |
| `allowCommands`, `commandSeconds`        | Whether `/tail` may follow a command; how long a command may run.                 |
| `pollMs`                                 | Milliseconds between looks at a file that is missing or cannot be watched.        |
| `redact`, `redactPatterns`               | Hide secrets in lines; more patterns (regular expressions) to hide.               |
| `prettyJson`                             | Show JSON lines as time, level, message and key=value.                            |
| `readNames`, `readFolders`, `readLines`  | What the model may read, and the default line count.                              |
| `readBytes`, `outputBytes`               | Bytes read from the end of a file; bytes of text in a result.                     |
| `fatalGlyph` ... `otherGlyph`            | The mark in front of each level.                                                  |

## Limits

The panel is drawn when you use `/tail` or press a button, so Refresh shows what arrived since; the Jobs tray
output is live. A line is cut to `maxLineChars`; a line's JSON is not re-wrapped.
