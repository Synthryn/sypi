# Loop

`/loop <prompt>` runs a prompt again and
again until a stop condition holds, so you can say "keep checking the deploy" or "keep watching until the tests pass"
once and walk away.

## Install

```sh
sypi --plugin install loop
```

Or open `/plugins` in a session, choose **Loop**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## `/loop`

| You type            | What happens                                                                              |
| ------------------- | ----------------------------------------------------------------------------------------- |
| `/loop <prompt>`    | Starts a loop: runs the prompt, checks the stop conditions, runs it again until one holds |
| `/loop 5m <prompt>` | The same on a timer: waits 5 minutes between runs (`10s` to `24h`; units `s`, `m`, `h`)   |
| `/loop continue`    | Runs the next step of a loop paused by **Between runs: confirm**                          |
| `/loop stop`        | Ends the running loop, or discards a paused one                                           |
| `/loop`             | Says whether a loop is paused                                                             |

A loop ends when the first of these happens:

- **The check passes.** If **Stop when this command succeeds** is set, it runs after every run, in the workspace, and
  exit code 0 ends the loop. It is run as one program with arguments, never through a shell (`;`, `|`, `$(…)` are plain
  arguments), and only the setting you wrote can name it: neither the prompt nor the model can.
- **The model reports done.** Every run asks the model to put `LOOP_DONE` on a line of its own when nothing more needs
  doing; the word inside a sentence does not count.
- **A limit is reached:** **Most runs** or **Most minutes** (active time; waiting for `/loop continue` is not counted).
- **You interrupt.** Interrupting (or `/loop stop` from another message) cancels the run in progress and starts no more.
- **A run fails or is refused.** The loop ends with the reason; nothing is retried.

### Timer and slowdown

With an interval the loop waits between runs instead of running back to back. The wait is self-paced: when a run's
answer is the same as the one before (nothing changed), the next wait is twice as long, up to **Longest wait**; an answer
that differs restores the interval. Turn **Slow down when nothing changes** off for a fixed interval. The wait is
interruptible (`/loop stop` or interrupt), and with an interval **Most minutes** counts the waiting too, so the loop
still ends. **Between runs: confirm** pauses instead of waiting.

## Settings (Settings > Plugins)

| Setting                         | Default  | Meaning                                                                                                                                                       |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Most runs                       | 10       | 1 to 200                                                                                                                                                      |
| Most minutes                    | 60       | 1 to 720                                                                                                                                                      |
| Stop when this command succeeds | none     | Words split on spaces, quotes group a word, e.g. `npm test --silent`                                                                                          |
| Check timeout (seconds)         | 60       | A check still running then is killed and counts as not passing                                                                                                |
| Slow down when nothing changes  | on       | With an interval: double the wait after an unchanged answer, up to Longest wait                                                                               |
| Longest wait (minutes)          | 60       | 1 to 1440                                                                                                                                                     |
| Between runs                    | continue | `continue`: the next run is told how the last answer ended; `repeat`: the same prompt, nothing added; `confirm`: pause after every run until `/loop continue` |

Settings **Token budget** (default 2,000,000; 0: none) and **Cost budget in US dollars** (blank: none) stop a loop once its own model turns have used that much; the result line says what it used. Models without a price count tokens only.

## Ratchet (agent tool, off by default)

A `ratchet` tool for measured improvement: the agent edits in its own turns, and the tool decides whether each edit
stays. Every `ratchet` call asks, since it runs the metric command and can restore files. Turn on **Offer the ratchet tool** in the settings (applies when the package starts) and set **Ratchet metric
command**; only you name the command, the agent never can, and it runs in the workspace without a shell.

Kickoff guidance for a prompt: _"Call `ratchet` with `start` to take the baseline. Make one focused change, call
`measure`, and read the verdict. A kept change is the new baseline; a reverted one is gone, so try something different.
Stop when it says the target was reached or the budget is used up."_

- **Reading the number.** The command must exit 0 and print either a `METRIC <n>` line (the last one wins) or end with a
  number: the last number on the last non-empty line. Output without a number is reported as an error, never guessed.
- **Actions.** `start` measures the baseline (optional `target` and `budget`); `measure` runs the command and keeps the
  edits when the number beats the best kept value (direction: setting `lower` or `higher`), otherwise restores them;
  `status`; `stop` (files stay as they are).
- **Limits.** A ratchet ends at the target or after `budget` measurements (never more than **Ratchet: most measurements**,
  default 20), and says why.
- **Revert.** The tool snapshots the workspace text files itself and, on a regression, writes back only files that
  changed since the last kept point, through the host's workspace write (with its consent). It never uses git. A
  file changed meanwhile is refused, not overwritten; files over 1 MiB or binary cannot be restored, so a worse result
  that touched one reverts nothing and says so. New files the agent created stay (a restore cannot delete). Folders
  such as `.git`, `node_modules`, `dist`, `build`, `target` and `.venv` are neither saved nor restored.

## What a loop may do

Each run is a `model.submit` with `admission: read-only`: the model can read, search and answer, but cannot edit, write,
run commands or call tools that change things, and nothing is approved on your behalf. The runs appear in the session
like any turn and use the profile's selected model. A loop that needs to change files has to be run by hand, one prompt
at a time.

State: a paused loop is kept in `paused.json` in the package's data folder. A loop that is running is not kept: if the
runtime stops, it ends.
