# Usage insights

Records how you use SyPi, on this machine only, and shows it in `/insights`: tokens, cost, speed, tools and approvals by day, model and project. It also adds the `/stats` page (tokens, cost, models, cache use, sessions, messages and tools by day, from your saved sessions; `stats.*` settings), which was the separate `stats` package before. An installed `stats` package keeps working, and provides the page instead of this one until you remove it. Nothing leaves the machine and nothing is timed at idle: the plugin only wakes when the runtime reports something, and it counts it.

## Install

```sh
sypi --plugin install usage-insights
```

Or open `/plugins` in a session, choose **Usage insights**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## What is recorded

Everything is an aggregate per day and project; no prompt, reply, command, argument, file path or file text is ever stored.

| Area           | Recorded                                                                                                                              |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| Model requests | per model: provider, count, input, output, cache read and written tokens, cost, time to answer (total and slowest), failed, cancelled |
| Tool calls     | per kind (`command`, `read`, `edit`, `write`, `mcp-tool`, ...): count, ok / failed / refused, time in the tool, slowest               |
| Approvals      | asked, allowed, denied, how long people took to answer (total and longest)                                                            |
| Work           | turns and their length, files touched, lines written by edits and writes, compactions, subagent runs (and failed), blocked runs       |
| Habits         | model requests by hour of the day, session length (first to last activity), day streaks                                               |

The cost is what the provider reported; otherwise it is worked out from your `prices`; a model with neither is counted in tokens and the panel says how many requests had no price. Time to answer is measured from the runtime's "request sent" event to its usage event, so it includes the whole streamed answer; the time to the first token is not reported by the runtime and is not recorded. Retries are not reported either: a failed request is counted as failed.

The host events it listens to are `model.requested`, `model.completed`, `model.usage`, `tool.finished`, `approval.waiting`, `approval.resolved`, `compaction.waiting`, `child.finished`, `child.failed`, `run.started`, `run.settled` and `run.blocked`. `tool.finished` and the `provider` / `cacheWriteTokens` fields of `model.usage` were added to the host for this plugin; they carry counts, kinds and durations only (see `docs/plugin-lifecycle.md`).

## The panel

`/insights [day|week|month|all] [csv|json]` opens it.

- **Show**: period (today, 7 days, 30 days, all time), model and project choices (a choice that has only one entry is left out). The numbers and every chart follow them.
- **Summary**: badges for requests, tokens, cost, tool calls and approvals asked, then cards for model requests (tokens, cache, speed, errors), tool calls, approvals (answer time), work (turns, files, lines, compactions, subagents) and habits (sessions, streak, busiest hour).
- **Charts** (pictures): tokens and cost per day (stacked input / output bars, a dot for the day's cost), model mix, time in tools, and the average time to answer an approval per day. A client that cannot show pictures gets the same four as text bars.
- **Refresh**, **Export CSV**, **Export JSON**.

The model filter applies to model requests; tools, approvals and work are not per model and follow the period and project only.

## Export

Export CSV / JSON writes a new file `usage-<day>-<time>.csv|json` into `exportFolder` (default `.sypi/usage`) in the workspace through the host's approved `workspace.write`: you see the file and approve it, and an existing file is never overwritten. A write holds at most 24 KB, so the newest days that fit are written and the panel says how many older days were left out; use a shorter period for the rest.

CSV is long-form, one row per day, project and model / tool / counter, with the columns `day,project,kind,name,count,failed,refused,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,cost_usd,total_ms,slowest_ms`. `kind` is `model` (`refused` = cancelled), `tool`, `approval` (`allowed`, `denied`, `answer-time`) or `work` (`turns`, `files`, `lines`, `compactions`, `subagents`, `blocked`). Names that start a spreadsheet formula are defused. JSON is the same days as the plugin keeps them, one day and project per line.

## Storage and size

One file, `insights.json`, in the package's private data folder. It keeps at most `retainDays` days, at most 24 projects per day, 32 models and 32 tools per project and day (the rest count as `other`), the 200 newest sessions, and never grows past 1.5 MB: when it would, the oldest days go first. Writes are atomic, and folders in use at the same time add to what the others wrote.

## Package settings

| Setting           | Meaning                                                                                                     | Default       |
| ----------------- | ----------------------------------------------------------------------------------------------------------- | ------------- |
| `enabled`         | Record usage at all (turning it off keeps what is there)                                                    | true          |
| `retainDays`      | Days of history kept (7-730)                                                                                | 90            |
| `utc`             | Days and hours follow UTC instead of local time                                                             | false         |
| `theme`           | Colours of the chart pictures, `dark` or `light` (the host does not tell a package its theme)               | dark          |
| `imageWidth`      | Width of the chart pictures in pixels (480-1200)                                                            | 720           |
| `modelsShown`     | Models and tools listed in the mix and time charts (3-12)                                                   | 6             |
| `exportFolder`    | Workspace-relative folder for exports; no `..`, no absolute path                                            | `.sypi/usage` |
| `dailyTokenLimit` | Tokens (input and output) a day the status line's `quota` segment counts against; 0 shows no segment        | 0             |
| `prices`          | `[{ model, input, output, cachedInput? }]` in USD per million tokens; `model` may end in `*`; as cost-guard | none          |

Host settings travel as JSON without fractions, so a fractional price is decimal text: `input: "2.5"`.

## Limits

- A session's length is first to last event the plugin saw, so a session left open and idle counts up to its last activity.
- The project name is the workspace folder's name: two folders of the same name count as one project.
- An event that finds the file busy for a whole second (another SyPi process does not give it free) is not counted.
- When more than 32 events of one kind are waiting, SyPi stops sending that kind, and it is not counted until the plugin starts again. Nothing is said.
- Data recorded before the plugin was installed does not exist; `/stats` has the receipts-based history.
