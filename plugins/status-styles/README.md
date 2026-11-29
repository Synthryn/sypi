# Status styles (optional)

`@sypi/status-styles` is separately installed; core neither imports nor bundles it. It adds status line
segments people often want, and `/status-style` (alias `/statusline-presets`) to preview and apply whole
layouts. It makes no model calls and adds no prompt text.

## Segments

Each is `statusline.segment.status-styles.<id>`; the status line's own settings place it (see
[status line](../../docs/statusline.md)).

| Id         | Shows                                                               | Read                                                    |
| ---------- | ------------------------------------------------------------------- | ------------------------------------------------------- |
| `git`      | `⎇ main ±3`: branch and changed files                               | `git status`, at most every `refreshSeconds`            |
| `clock`    | `14:05` or `2:05 PM`                                                | the clock, minute resolution                            |
| `battery`  | `bat 82%` or `⚡82%`; warning at 35%, danger at 20%                 | `pmset` (macOS) or sysfs (Linux), at most once a minute |
| `cost`     | `$0.42 · 12k tok`: this session's provider-reported cost and tokens | model usage events                                      |
| `model`    | `sonnet-5-5`: the model of the last call                            | model usage events                                      |
| `load`     | `load 1.42`; warning at one per core, danger at two                 | `os.loadavg()`                                          |
| `versions` | `node 22.1 · py 3.12` for what the workspace uses                   | `node`/`python3 --version`, every 10 minutes            |
| `focus`    | `focus 12m`, then `focus done`                                      | the focus timer                                         |

A segment with nothing to say (no git repository, no battery, no call yet) takes no room.

**Nothing runs on a timer and nothing runs for a hidden segment.** Segments refresh when the host calls the
package: before each model request, after each model call (cost, model), and when you use a command or press a
panel button. The clock and the focus countdown are published once as time tokens (`{time:24}`,
`focus {left:<end>}`) that the host expands itself, redrawing once a minute (one shared timer, only while
such a segment is showing), so they stay current while the session sits idle. A segment that is not
enabled reads nothing and publishes nothing.

## Settings

| Setting          | Default                  | What it does                                                                |
| ---------------- | ------------------------ | --------------------------------------------------------------------------- |
| `segments`       | `["git","model","cost"]` | The segments that are shown and computed. The battery is off by default.    |
| `clock24h`       | `true`                   | 24-hour clock instead of 12-hour with AM/PM.                                |
| `tones`          | `true`                   | Colour a segment by state (dirty tree, low battery, high load, focus done). |
| `refreshSeconds` | `15` (5-3600)            | Fewest seconds between two `git` reads.                                     |
| `focusMinutes`   | `25` (1-180)             | Length of a focus session started without a number.                         |

## `/status-style`

A panel with four presets, each previewed with the live text of this package's segments (Minimal, Developer,
Full, Powerline-like: the Developer layout plus the clock, drawn as chips with an arrow separator).
**Apply** writes `left`, `right`, `separator` and `chips` in the `[statusline]` table of the workspace's
`.sypi/settings.toml` through the host's approved `workspace.write`: the host shows the diff and asks, and a
file changed in between is refused. Other keys and tables in the file are left alone. Applying also turns on
exactly the segments the preset lists (kept in the package's data folder); **Use package settings** drops
that choice. A preset names SyPi's own segments too, so it may reorder `mode`, `plan` and the rest.

## `/focus-timer` (alias `/pomodoro`)

`/focus-timer start [minutes]`, `/focus-timer stop`; `/focus-timer` alone shows the time left or starts a session. The timer is an
end time per session, so it needs no process; the status shows `focus done` for ten minutes after it ends.
