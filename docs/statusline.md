# Status line

The status line is one row at the bottom of the screen made of _segments_. Each segment is its
own slot, `statusline.segment.<id>`, and draws a short piece of text or nothing. The Zen
interface (`ui.mode = "zen"`) keeps the conversation, the composer and this row.

## Segments

| Id             | Shows                                                                                                                                                                       | Text settings                                                                                                                                                     |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime`      | Whether the client is attached to the runtime                                                                                                                               | `statusline.runtimeLabel`                                                                                                                                         |
| `profile`      | The active profile                                                                                                                                                          |                                                                                                                                                                   |
| `workspace`    | The workspace path, leading folders dropped to fit                                                                                                                          | `statusline.workspaceMax` (28 cells), `statusline.ellipsis`                                                                                                       |
| `model`        | The model in use                                                                                                                                                            |                                                                                                                                                                   |
| `run`          | idle, running, failed or cancelled                                                                                                                                          | `statusline.runIdle`, `runRunning`, `runFailed`, `runCancelled`                                                                                                   |
| `theme`        | The active theme's name                                                                                                                                                     |                                                                                                                                                                   |
| `host`         | SSH host, mosh, tmux, zellij or herdr when you are in one                                                                                                                   | `environment.sshLabel` (`ssh {host}`), `statusline.hostJoin` (`+`), `localHost`, `runtimeHost`                                                                    |
| `context`      | Context-window use of the conversation                                                                                                                                      | `session.contextLabel` (`ctx {percent}%`), `contextEstimatedLabel` (`ctx {percent}%`), `contextUnavailableLabel` (`ctx ?`; empty hides it), `session.contextShow` |
| `subscription` | A paused subscription and the time until it resumes                                                                                                                         | `subscription.segment`, `subscription.resuming`, `subscription.enabled`                                                                                           |
| `agents`       | Subagents: active and total                                                                                                                                                 | `subagents.segmentLabel`, `subagents.segmentFormat` (`{label} {active}/{total}`)                                                                                  |
| `clock`        | The time of day (minute resolution)                                                                                                                                         | `turns.clock` (also used by message times)                                                                                                                        |
| `focus`        | Focus timer: `focus 12m`, then `focus done` for ten minutes                                                                                                                 | `statusline.focusMinutes`                                                                                                                                         |
| `changes`      | Files the agent changed, with added and removed lines                                                                                                                       | `changes.segment` (`{files} files +{added} -{removed}`; empty hides it)                                                                                           |
| `git`          | Branch, `±n` changed paths, `↑n` unpushed, `↓n` unpulled                                                                                                                    |                                                                                                                                                                   |
| `diff`         | Lines added and removed against HEAD, staged and unstaged together: `+12 −3` (`-` with `appearance.ascii`); binary files are ignored; hidden at 0/0 or outside a repository |                                                                                                                                                                   |
| `cost`         | Session spend and tokens from the runtime's receipts                                                                                                                        |                                                                                                                                                                   |
| `load`         | One-minute load average (warns at one per core)                                                                                                                             |                                                                                                                                                                   |
| `battery`      | Battery charge; hidden on a machine without one (macOS, Linux)                                                                                                              |                                                                                                                                                                   |
| `versions`     | Versions of the tools the workspace uses (node, py, go, rust)                                                                                                               |
| `tokens`       | Session tokens: `in 12k out 3.1k total 15k`                                                                                                                                 |
| `cache`        | Share of input read from the provider's cache: `cache 40% (4.8k read)`; hidden when no provider reports it                                                                  |
| `rate`         | Output tokens a second of the newest turn: `42 tok/s`                                                                                                                       |
| `tokrate`      | Live answer speed while a reply streams: `42 tok/s`; off by default and placed only once listed in a group                                                                  | `tokenRate.statusSegment` (off), `tokenRate.idle` (`last` keeps the last turn's figure between turns, `hidden` clears it)                                         |
| `elapsed`      | `turn 12s session 4m05s`: the newest turn and the session's working time                                                                                                    |
| `pr`           | Pull request and checks state, published by the `github` package                                                                                                            |
| `quota`        | `quota 40% (400/1.0k)` of a daily token limit, published by the `usage-insights` package (`dailyTokenLimit`; 0 hides it)                                                    |                                                                                                                                                                   |

A segment that has nothing to say (no host facts, no pause, no changes) takes no room. One still
waiting on its first read (the runtime, git, cost, load, battery, tool versions) holds its place
with the ellipsis, so the bar paints at once and fills in as the reads come back.

While the window has lost its runtime, the row begins with `reconnecting, next try in 8 s` and the key
that tries now, whatever segments you chose; see [Losing the runtime](cli.md#losing-the-runtime).

Segments are buttons: a press (or Tab to it, then Enter) runs an action. `runtime` and `context`
open Status, `profile` the profile picker, `workspace` the projects picker (else the file tree), `model` the model
picker, `agents` the agent list, `jobs` the job list and `notifications` the notification center.
A segment with no action, or whose action is not installed, stays plain text. A segment render may
return `{ text, tone, action }` to name another action id. Package status segments carry no action
yet, because the plugin protocol has no field for one.

`git`, `diff`, `cost`, `load`, `battery` and `versions` read the machine, and only while they are on the bar:
`git` (and `diff`, which shares its read: `git diff --numstat HEAD` runs beside `git status`, no second cycle) and `cost` when they first show, when a run ends and when the workspace or session changes;
`versions` once per workspace; `load` and `battery` at the shared minute tick. Nothing polls, and a
bar without them never runs a probe.

## Choosing and ordering

Two comma-separated lists place the segments:

```toml
[statusline]
left = "runtime,profile,workspace,model"
right = "subscription,context,agents,run,theme,host"
```

A segment named in neither list is hidden. `statusline.unlisted` (`right`, `left` or `hidden`)
decides where segments added by packages, and the built-in `changes` segment, go when no list
names them. `statusline.preset` (`custom`, `minimal`, `developer`, `full` or `chips`) swaps in a
whole bar at once: the preset's left, centre and right segments, separator and chips replace those
settings; `custom` uses yours. `statusline.pluginStatus` off hides every segment packages publish,
and `statusline.transparent` draws the bar with no background of its own. `statusline.separator` (`  ·  `) is drawn between the segments of a group.

The zen and minimal interfaces draw one row from the same settings, so one setting changes all
three: the preset, `left`, `center`, `right` (the `narrow*` lists below `narrowBelow`),
`unlisted`, `pluginStatus`, `priority`, `separator` and `separatorStyle`, `segmentIcons`,
`segmentTones`, `tones`, `chips`, `transparent`, `foreground`, `gap` and `workspaceMax`. A segment a
package registered for Full only does not appear there. Fills, background, density, side width
and position are Full's.

`statusline.gap` is `blank` or `rule`: a solid thin line across the space between the left and
right groups. The `omp` preset reproduces Oh My Pi's bar (profile, model, folder, git, context
and cost joined by thin chevrons, with the rule across the gap).

When the terminal is too narrow, the segment last in `statusline.priority` is dropped first
(default order, most to least important: `runtime, privacy, mode, context, plan, subscription, run, host,
agents, jobs, notifications, model, clock, profile, workspace, git, diff, cost, theme, versions, load,
battery`), always keeping at least one, and the model to the end. The bar beside the context use goes before any segment does. A segment missing from the list
goes before any listed one.

The **status line editor** (Alt+S, `editors.keyStatusline`; also on the settings page) lists every
segment under Left, Right or Hidden with a live preview. Shift+Left/Right moves a segment between
groups, Shift+Up/Down reorders it, Alt+Up/Down changes how long it survives on a narrow terminal
(`editors.key*`).

## Style

Customizing the bar never needs a package. In Settings > Appearance > Status line (and the editor
below) every choice previews live, once as wide as the page and once at 45 columns, the width of a phone.

- **Presets** (Minimal, Developer, Full, Chips) stage `left`, `center`, `right`, `separator`,
  `chips` and `density` together; Save keeps them.
- **Groups**: `statusline.center` is a third group between left and right. It sits in the exact middle
  of the bar whenever both sides leave room for it, and flows between them on a narrower bar.
- **Colour and icon per segment**: `segmentTones = "model=accent,run=info"` (neutral, info, success,
  warning, danger, accent) and `segmentIcons = "model=✦,workspace=▸"`. A pair wins over the colour a
  segment asks for, and over `tones = false`.
- **Density**: `compact`, `comfortable` (default) or `spacious`: 1, 2 or 3 cells of padding at each end.
- **Narrow layout**: below `statusline.narrowBelow` columns (60) `narrowLeft`, `narrowCenter` and
  `narrowRight` replace the three wide lists, when any of them is set. Truncation priority still applies.
- **Clock and focus timer**: both follow the host's one shared minute tick, which runs only while one of
  them is on screen. `/focus-timer start [minutes]`, `/focus-timer stop` (alias `/pomodoro`) drive the timer;
  with no number it runs `statusline.focusMinutes` (25).

- **Position**: `statusline.position` (`bottom`, default; `top`; `side`). `side` is a column at the
  right edge, `statusline.sideWidth` cells wide (28), one segment a row; below `narrowBelow` columns
  it falls back to the bottom so a 45-column terminal keeps its width.
- **Bar colours**: `statusline.foreground` and `statusline.background` take `#rrggbb` (empty keeps the
  theme). `statusline.transparent` wins over a background. `segmentTones` also takes `#rrggbb` for a
  segment's text, and `segmentFills = "model=#224466"` fills a segment's background.
- **Separator style**: `statusline.separatorStyle` is `custom` (the `separator` text, default), `pipe`,
  `slash`, `powerline`, `powerline-thin`, `block` or `none`. In ASCII mode each draws a plain stand-in
  (`|`, `/`, `>>`, `>`, `#`).
- **Model format**: `statusline.modelFormat` is `name` (default), `id`, `id+effort`, `short` (no
  provider or date), `short+effort` or `short+provider`.
- **Provider icon**: `statusline.providerIcon` (off by default) puts the provider's icon from the
  active icon pack before the model name.
- **Git**: `statusline.gitBranch` (on) names the branch; `statusline.gitDetail` is `count` (`±n`,
  default), `split` (`+staged ~unstaged ?untracked`, as Oh My Pi shows it) or `none`.
- **Workspace style**: `statusline.workspaceStyle` is `path` (default, cut in the middle to `workspaceMax`: the first folder and the last ones stay, `~/…/src/app`), `name`
  (the folder alone) or `short` (leading folders as their first letter: `~/w/app`).
- **Clock seconds**: `statusline.clockSeconds` (off) adds `:ss` to the `clock` segment.
- The `omp` preset sets `split` and `short` too. Every one of these is read by the Full, Zen and
  Minimal bars from the same segment parts.
- **Effort segment**: `effort` shows the current effort level on its own, apart from the model name.
- **Separator style**: `ascii` joins segments with a plain `>`, for terminals without symbol fonts.
- **Automatic effort**: with `effort.default` = `auto` the model segment shows the level chosen for
  the last prompt as `auto→high` (just `auto` until one is chosen); see `docs/providers.md`.
- **Rate and quota limits**: the runtime reports no streaming timestamps, so `rate` is the turn's
  output tokens over its whole wall time, tool and wait time included. `quota` is a limit you set,
  not the provider's own rate limit. `tokrate` is an estimate from the answer text the client
  receives (three bytes a token, over the last three seconds of streaming, refreshed twice a
  second). Reasoning that is not streamed to the client is not counted, so it shows nothing until the
  answer starts, and pauses over 2.5 seconds (tool calls) show nothing until text flows again.

## Templates

A text that fills values names them in braces: `{percent}`, `{host}`, `{window}`, `{provider}`,
`{plan}`, `{countdown}`, `{files}`, `{added}`, `{removed}`, `{label}`, `{active}`, `{total}`. Each
setting's description says which it takes. Edit a text to reword a segment, or set it empty where
the description says so to hide it.

```toml
[statusline]
runIdle = "ready"
separator = " | "

[session]
contextLabel = "{percent}% of context"

[changes]
segment = "{files} changed"
```

## Segments from packages

A package contributes `statusline.segment.<id>` through the slot registry (see [slots](slots.md)).
Segments declared by an installed, enabled extension appear as
`statusline.segment.<extension id>.<segment id>` and disappear when it is removed or turned off.
A segment renders a string, or `null` to hide.

## Pills above the composer

Set `layout.dockPills` (off by default) to also show a row of pills directly above the composer.
The row takes the `jobs`, `agents` and `todos` segments (`todos` reads `done/total todos` while the
agent has a plan) and every segment a package contributes, in that order. A segment with no text
makes no pill, so the row is empty, and not drawn, when nothing is running. Pills are read-only
and a full-screen page hides the row. The status line itself is unchanged.
