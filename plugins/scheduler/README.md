# Scheduler

The plugin runs prompts and shows
reminders at times you choose: once (`in 20m`, `at 9am`, `2026-12-24 8:00`) or repeatedly (`every 2h`,
`every weekday 9:00`, or a cron expression). It adds no prompt text and makes no model call until a scheduled
prompt is due.

## Install

```sh
sypi --plugin install scheduler
```

Or open `/plugins` in a session, choose **Scheduler**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## `/schedule` (aliases `/cron`, `/remind`)

| You type                                                          | What happens                                                  |
| ----------------------------------------------------------------- | ------------------------------------------------------------- |
| `/schedule`, `/schedule list`                                     | Opens the panel                                               |
| `/schedule every weekday 9:00 run: summarize open PRs`            | Asks the agent (read-only) at 9:00 on weekdays                |
| `/schedule in 20m remind me to check the deploy`                  | Shows a reminder notification in 20 minutes                   |
| `/schedule 0 9 * * 1-5 run: ...`, `cron */15 * * * * remind: ...` | The same with a five-field cron expression                    |
| `/schedule pause 2`, `resume 2`, `delete 2`                       | Pauses, resumes or deletes schedule #2                        |
| `/schedule fire`, `/schedule fire 2`                              | Runs what is due now, or schedule #2 now (what the wake runs) |

What to do is `run: <prompt>` (or `run <prompt>`) or `remind me to <text>` (`remind: <text>`).

### When

Times are local. `in 1h30m`, `in 2 hours`; `at 9am`, `at 17:30`, `today at 17:00`, `tomorrow 14:30`
(a clock time that has passed today means tomorrow); `2026-12-24 8:00`; `every 30m`, `every 2 hours`
(at least a minute), `hourly`; `every day|daily|weekday|weekend [at] 9:00` (9:00 when no time is given),
`every mon,thu 17:30`; cron `minute hour day month weekday` with lists, ranges, steps and `jan`/`mon`
names (when both day and weekday are set, either one matches). One-time schedules are done once they fire.

`at limit reset 3:40pm` (also `when the usage limit resets at 3:40pm`) fires once, a minute after the time your provider
shows for its usage limit to reset (tomorrow when that time has passed today). The host does not tell packages when a limit
resets, so you give the time; a schedule without one is refused.

## The panel

A field to add a schedule, and one group per schedule: what it does, **Next** (time and how far away), **Last**
(how it went, the host job it was, and its answer; **Copy result** copies it), and buttons for pause or resume, **Run now**
(puts `/schedule fire <n>` in the message box: a view cannot start a model turn, only a command can) and delete. At most
12 schedules.

## How it runs

- The package publishes the time of the earliest schedule as a `wake:` node (docs/plugin-sdk.md, "Wake at"). The runtime
  keeps one timer for it, nothing while no schedule is waiting, and runs `/schedule fire` when it is due, with no client
  attached. There is no polling.
- A due prompt is a job in the Jobs tray (`/jobs`): `model.submit` with `admission: read-only`, so the agent can read but
  not edit, write or run commands; its answer is the job's output and the schedule's last result. One prompt runs per
  call; a second that is due runs right after. A prompt that takes more than two minutes fails.
- **Unattended runs** (Settings > Grants > Scheduled and heartbeat runs) decide what a due prompt may do with nobody
  there. `Read only` is the default and is what is described above. `Pre-approved` lets it write, run commands and send
  only with the grants you pick in that list ahead of time; the same grants a session offers (files, commands, MCP
  tools, plugin destinations). Anything outside the list is refused, never queued for a person, and shows up in the
  run's tool results and its answer. The choice is the profile's: this package, a model and a plugin cannot select it
  or add a grant. A change applies to runs that start after it; revoking a grant stops an already running prompt at its
  next action.
- A due reminder is a notification (`/inbox` keeps it).
- Schedules, their numbers and last results are in `schedules.json` in the package's data folder; a file that does not
  parse is set aside as `schedules.json.bad`.

## Daily briefing

No new code: four packages compose a morning briefing.

1. **Scheduler** (`@synthryn/sypi-scheduler`) fires a prompt every weekday morning:

   ```
   /schedule every weekday 8:30 run: Morning briefing. Search the web for news on <my topics> (web.search, and
   web.fetch for the two best pages), recall what I noted about my current projects (memory.recall) and give me
   at most ten lines: top stories, then what my notes say is open today.
   ```

2. **Search and fetch** (`@synthryn/sypi-search-fetch`) gives that run `web.search` and `web.fetch`; **Memory** (`@synthryn/sypi-memory`)
   gives it `memory.recall`. A scheduled prompt runs read-only unless you pre-approved grants (Settings > Grants), so it can read both but writes nothing; save what you
   want remembered yourself with `memory.write` in a normal session.
3. The answer is the job's output (`/jobs`) and the schedule's **Last** result. **Notifications** (`/notifications`)
   sets how SyPi tells you when something needs attention, and `/schedule remind` adds a plain reminder alongside:
   `/schedule every weekday 8:25 remind: your briefing runs in five minutes`.

The consent for the web tools is the profile's ordinary policy; save a grant for those two tools so the unattended run can
use them (an "allow once" answer is spent on one call). A prompt is at most 1500 characters; keep the topics short and let memory hold the detail.

## Budgets and expiry

Settings **Token budget** (default 2,000,000; 0: none) and **Cost budget in US dollars** (blank: none) apply to each schedule's own model turns; a schedule that reaches one is paused and its result line shows the total. A schedule expires after 30 days and is paused, as it is after five failed runs in a row; `/schedule resume` renews it, and the expiry notice names the command that stops it expiring.

## Limits

- Runs while the SyPi runtime lives. Closing the client ends the runtime after 30 s; start it with
  `sypi-runtime --state-directory <dir> --workspace <dir> --background` to keep schedules firing while SyPi is closed.
  A schedule that came due while no runtime was running runs once on the next start (and is logged late), then follows its
  pattern.
- Daylight-saving changes can move a cron time by an hour that day.
- Prompts are at most 1500 characters.
