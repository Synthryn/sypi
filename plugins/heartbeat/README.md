# Heartbeat

The plugin makes SyPi check in on its own:
every so often the agent works through a checklist you wrote and you hear about it **only when something needs
you**. A check-in that finds nothing is recorded in the panel and costs you no attention. It adds no prompt text to
your own turns and makes no model call until a check-in is due.

## Install

```sh
sypi --plugin install heartbeat
```

Or open `/plugins` in a session, choose **Heartbeat**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## `/heartbeat`

| You type                          | What happens                                                                               |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `/heartbeat`                      | Opens the panel: next check-in, last result, the history, Start / Pause, Run now, the path |
| `/heartbeat start`, `resume`      | Starts (or resumes) the schedule; the first check-in is one interval from now              |
| `/heartbeat pause`                | Stops the schedule; nothing is due until you resume                                        |
| `/heartbeat now`                  | Runs one check-in now, started or not; the next one is one interval after it               |
| `/heartbeat path notes/checks.md` | Uses that file instead of the setting; `/heartbeat path` alone goes back to the setting    |
| `/heartbeat approve`              | Shows the whole workspace checklist, with the button that allows exactly that text         |
| `/heartbeat keep`                 | Stops the schedule expiring                                                                |
| `/heartbeat beat`                 | What the wake runs: a check-in when one is due, otherwise nothing                          |

Nothing runs until you start it once. After that the schedule survives restarts (the runtime keeps the wake).

Check-ins pause after 30 days (`/heartbeat keep` turns that off), after 5 failures in a row, or when they reach the
token or cost budget; `/heartbeat resume` starts again with a fresh budget. Each workspace has its own schedule and
history. A schedule started before this version has to be started again.

## The checklist

The text of one file is the prompt: a markdown list of what to look at (`- are there failing checks on my open
PRs?`, `- is the staging site up?`). A relative path is looked for in the workspace, then in the package's data folder;
an absolute path or `~/…` is used as it is. A workspace file can arrive with a cloned repository, so it is used only
after you approve it, and again after every change: `/heartbeat approve` (or **Read and approve** in the panel) shows
all of its text, and **Approve checklist** below it allows exactly that text once you have read to its end. The command
alone allows nothing. At most 8000 characters are read. With no file, or an empty one, a
check-in is recorded as skipped and the model is not asked. The model is asked, read-only (it can read but not edit,
write or run commands), to reply with exactly the quiet word when nothing needs attention, and otherwise with a short
note.

## Settings (Settings > Plugins)

| Setting                        | Default        | Meaning                                                                                                    |
| ------------------------------ | -------------- | ---------------------------------------------------------------------------------------------------------- |
| Token budget                   | 10,000,000     | Check-ins pause once they have used this many tokens (0: no limit)                                         |
| Cost budget in US dollars      | none           | The same for cost; models without a price count tokens only                                                |
| Minutes between check-ins      | 30 (5 to 1440) | Time from one check-in to the next due one                                                                 |
| Active hours                   | any time       | Local `09:00-18:00` (or `22:00-06:00` overnight); a check-in that would fall outside waits for the opening |
| Checklist file                 | `HEARTBEAT.md` | See above                                                                                                  |
| Nothing-to-report reply        | `HEARTBEAT_OK` | A reply that is this word with only punctuation or markup around it is quiet; anything else needs you      |
| When something needs attention | `inbox`        | `inbox` (a notification `/inbox` keeps), `desktop` (an operating system notification), `both`, `none`      |
| Also post to a connected API   | off            | Posts `{"text": …}` to the first POST address added for this package (below)                               |
| Check-ins kept in the panel    | 10             | Most recent ones shown (50 are kept)                                                                       |

A changed interval or hours apply at the next time the panel is drawn (open it, or press Refresh) and from the next
check-in on; the interval is counted from the last check-in.

### Posting to Slack

Create an incoming webhook in Slack, then run the palette action **Connect an HTTP API** with the webhook address and no
token: that adds a consented `POST` address to this package. Turn on **Also post to a connected API**. An alert is sent
there as `{"text": "<note>"}` in addition to the notification; a failed post is added to the entry in the panel and never
hides the notification. Posting is off by default; the address is only reached after you consent to it.

## How it runs

- The package publishes the next due time as a `wake:` node (docs/plugin-sdk.md, "Wake at"). The runtime keeps one timer
  for it and runs `/heartbeat beat` when it is due, with no client attached. The client holds no timer and nothing polls.
- A check-in is `model.submit` with `admission: read-only`. A read that needs your approval waits like any run; nobody is
  attached to answer, so the turn ends at two minutes, is recorded as failed and raises the alert (`The check-in could
  not finish: …`). Keep the checklist to what the agent may read without asking.
- **Unattended runs** (Settings > Grants > Scheduled and heartbeat runs): `Read only` (the default) is what this page
  describes. `Pre-approved` lets a check-in write, run commands or send only with the grants you list there ahead of
  time; anything else is refused instead of waiting for you, and is recorded in the check-in's result. The profile owns
  the choice (this package, a model and a plugin cannot change it); a change applies to check-ins that start after it,
  and revoking a grant blocks the next action of a check-in already running.
- A late wake (the machine slept, the runtime was down) runs once and the next one is one interval after it.
- Outside the active hours a check-in that still arrives is recorded as skipped and not run; `/heartbeat now` ignores
  the hours.
- State (started or paused, the next time, your path, the history) is one `heartbeat-<workspace hash>.json` per workspace in the
  package's data folder; a file that does not parse is set aside as `heartbeat-<hash>.json.bad-<time>`.

## Limits

- Runs while the SyPi runtime lives. Closing the client ends the runtime after 30 s; start it with
  `sypi-runtime --state-directory <dir> --workspace <dir> --background` to keep check-ins coming while SyPi is closed.
- Check-ins are read-only unless you pre-approved grants (see above) and take the profile's selected model; they appear in the session like any turn.
- One check-in runs at a time.
