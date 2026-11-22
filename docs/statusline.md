# Status line

The status line is one row at the bottom of the screen made of _segments_. Each segment is its
own slot, `statusline.segment.<id>`, and draws a short piece of text or nothing. The Minimal
composition (`layout.composition = "minimal"`) keeps only the transcript, the composer and this
row.

## Segments

| Id             | Shows                                                     | Text settings                                                                                                                                                      |
| -------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `runtime`      | Whether the client is attached to the runtime             | `statusline.runtimeLabel`; `labels.statusPlaceholder` while detached                                                                                               |
| `profile`      | The active profile                                        |                                                                                                                                                                    |
| `workspace`    | The workspace path, leading folders dropped to fit        | `statusline.workspaceMax` (28 cells), `statusline.ellipsis`                                                                                                        |
| `model`        | The model in use                                          |                                                                                                                                                                    |
| `run`          | idle, running, failed or cancelled                        | `statusline.runIdle`, `runRunning`, `runFailed`, `runCancelled`                                                                                                    |
| `theme`        | The active theme's name                                   |                                                                                                                                                                    |
| `host`         | SSH host, mosh, tmux, zellij or herdr when you are in one | `environment.sshLabel` (`ssh {host}`), `statusline.hostJoin` (`+`)                                                                                                 |
| `context`      | Context-window use of the conversation                    | `session.contextLabel` (`ctx {percent}%`), `contextEstimatedLabel` (`ctx ~{percent}%`), `contextUnavailableLabel` (`ctx ?`; empty hides it), `session.contextShow` |
| `subscription` | A paused subscription and the time until it resumes       | `subscription.segment`, `subscription.resuming`, `subscription.enabled`                                                                                            |
| `agents`       | Subagents: active and total                               | `subagents.segmentLabel`, `subagents.segmentFormat` (`{label} {active}/{total}`)                                                                                   |
| `changes`      | Files the agent changed, with added and removed lines     | `changes.segment` (`{files} files +{added} -{removed}`; empty hides it)                                                                                            |

A segment that has nothing to say (no host facts, no pause, no changes) takes no room.

## Choosing and ordering

Two comma-separated lists place the segments:

```toml
[statusline]
left = "runtime,profile,workspace,model"
right = "subscription,context,agents,run,theme,host"
```

A segment named in neither list is hidden. `statusline.unlisted` (`right`, `left` or `hidden`)
decides where segments added by packages, and the built-in `changes` segment, go when no list
names them. `statusline.separator` (`  ·  `) is drawn between the segments of a group.

When the terminal is too narrow, the segment last in `statusline.priority` is dropped first
(default order, most to least important: `runtime, subscription, run, agents, context, model,
profile, workspace, theme, host`), always keeping at least one. A segment missing from the list
goes before any listed one.

The **status line editor** (Alt+S, `editors.keyStatusline`; also on the settings page) lists every
segment under Left, Right or Hidden with a live preview. Shift+Left/Right moves a segment between
groups, Shift+Up/Down reorders it, Alt+Up/Down changes how long it survives on a narrow terminal
(`editors.key*`).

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
