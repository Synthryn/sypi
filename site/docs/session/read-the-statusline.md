# Read the statusline

The statusline is the two-line readout under the composer. Each item in it is a segment, and this
is what every number means.

Line one holds boxed cells. Line two holds items separated by `·`. A third line appears only
when a session-wide warning is active.

Many segments carry a Nerd Font glyph. The readings below leave the glyphs out.

## What each segment reports

| Segment      | Line | Reads                                | Meaning                                                             |
| ------------ | ---- | ------------------------------------ | ------------------------------------------------------------------- |
| `blocked`    | 1    | `blocked 12m`                        | the provider told SyPi to back off; the time left                   |
| `model`      | 1    | `sonnet-4-5 high`                    | the current model, then the effort level                            |
| `context`    | 1    | `ctx 42% 200k`                       | how full the context is, then the context window size               |
| `usageLimit` | 1    | `42%`                                | the worst live subscription window across every provider            |
| `tps`        | 1    | `78 tok/s (+120)`                    | output speed now; the bracket is the subagents' combined rate       |
| `follow`     | 1    | `app.ts:118`                         | the file name and line the agent is touching                        |
| `branch`     | 1    | `main ↑2  3 +40 -12`                 | branch, unpushed commits, then changed files, insertions, deletions |
| `profile`    | 1    | `work`                               | the active profile                                                  |
| `agent`      | 1    | `reviewer`                           | the subagent whose work is in the foreground                        |
| `agentsPill` | 1    | —                                    | the status text the subagents extension publishes                   |
| `cost`       | 2    | `$0.42 session`                      | money spent this session                                            |
| `cache`      | 2    | `cache 78%`                          | cached reads as a share of all input-side tokens                    |
| `tokens`     | 2    | `↑1.2k ↓340`                         | session totals: input including cache reads, then output            |
| `latency`    | 2    | `12.3s`                              | how long the last turn took                                         |
| `egress`     | 2    | `4 !example.com`                     | distinct hosts reached this session; `!` marks a new one            |
| `usage`      | 2    | `Claude 5h ▓▓░░░ 42% · 7d ▓░░░░ 18%` | one row per provider, one bar per window                            |
| `elapsed`    | 2    | `1h23m`                              | time since the session started                                      |
| `tempo`      | 2    | `ttft 420ms · gen 78 tok/s`          | time to first token, then generation speed                          |
| `goal`       | 2    | the goal text                        | the standing goal for this session                                  |
| `dir`        | 2    | `~/code/sypi`                        | the working directory                                               |
| `plan`       | 2    | `plan`                               | plan-only mode is on and the agent cannot write                     |

`model` and `context` never get dropped when the terminal is narrow. Neither does the first usage
row, the cost, the cache rate, a live back-off, or the plan marker.

## What you see with no configuration

A fresh profile shows the model, the context percentage, the profile name, the branch, the working
directory, and the counters that have data: cost, cache rate, token totals, elapsed time, and the
usage rows your provider reports.

Five segments stay off until you turn them on: `tempo`, `latency`, `usageLimit`, `follow`, and
`egress`. A sixth toggle, `contextMeter`, redraws the `context` cell as a bar. See
[Choose what the statusline shows](../configure/choose-what-the-statusline-shows.md).

## Why a segment is missing

Work through these in order.

1. **It has no data yet.** `cost`, `cache`, `tokens`, `latency`, `goal`, `agent`, and `branch` only
   render once there is something to report. `branch` needs a git repository.
2. **Its toggle is off.** `tempo`, `latency`, `usageLimit`, `follow`, and `egress` need a profile
   field set to `true`. Listing one in the order is not enough.
3. **The order hides it.** A profile with a `statusline.order` list shows only the segments in that
   list.
4. **The line ran out of room.** SyPi drops segments right to left until the line fits. Widen the
   terminal and the dropped segments come back.

## The usage backoff timer

`blocked` appears when a provider has told SyPi to wait, and counts down the time left. It leads
line one and survives every width, because it is the one reading that changes what you do next.

## Usage windows, and when a number is stale

Each usage row draws one bar per window the provider reports. `5h` and `7d` come first; anything
else follows alphabetically.

| What you see   | What it means                                                                |
| -------------- | ---------------------------------------------------------------------------- |
| `5h ▓▓░░░ 42%` | 42% of the five-hour window is used                                          |
| `7d refilled`  | the window's reset time has passed, so the old number no longer describes it |
| `? 42%`        | the reading is older than the freshness budget, and the colour is dropped    |
| `stale 18m`    | how long ago the reading was taken                                           |
| ` 2h04`        | how long until the soonest window resets                                     |

The default freshness budget is ten minutes.

## What the colours mean

Bars and percentages are green below the warn threshold, amber at or above it, and red at or above
the critical threshold.

| Meter         | Warn | Critical | Set by                                        |
| ------------- | ---- | -------- | --------------------------------------------- |
| context       | 70%  | 90%      | `statusline.thresholds.context`               |
| usage windows | 75%  | 90%      | `usageLedger.warn` and `usageLedger.critical` |

`statusline.thresholds.usage` overrides the usage-window levels when you set it. Without it the
usage ledger owns them, so the statusline and the usage board never grade the same number twice.

## The warnings line

A third line appears when the session is running with permissions bypassed, or with ultra mode on.
It uses the error colour, and it is the only part of the statusline that is not configurable.

## If the model cell says `no model · /model`

No model is selected yet. Run `/model` and pick one. The effort level is hidden while this reads,
because an effort beside "no model" would look like a live setting.

## Next

- [Choose what the statusline shows](../configure/choose-what-the-statusline-shows.md) — turn segments on, off, and into your order
- [Shorten a long session](shorten-a-long-session.md) — what to do when the `context` cell turns amber
- [Change the model](change-the-model.md) — pick the model the `model` segment reports
