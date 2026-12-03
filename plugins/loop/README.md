# Loop (optional)

`@sypi/loop` is separately installed; core neither imports nor bundles it. `/loop <prompt>` runs a prompt again and
again until a stop condition holds, so you can say "keep checking the deploy" or "keep fixing until the tests pass"
once and walk away.

## `/loop`

| You type         | What happens                                                                              |
| ---------------- | ----------------------------------------------------------------------------------------- |
| `/loop <prompt>` | Starts a loop: runs the prompt, checks the stop conditions, runs it again until one holds |
| `/loop continue` | Runs the next step of a loop paused by **Between runs: confirm**                          |
| `/loop stop`     | Ends the running loop, or discards a paused one                                           |
| `/loop`          | Says whether a loop is paused                                                             |

A loop ends when the first of these happens:

- **The check passes.** If **Stop when this command succeeds** is set, it runs after every run, in the workspace, and
  exit code 0 ends the loop. It is run as one program with arguments, never through a shell (`;`, `|`, `$(…)` are plain
  arguments), and only the setting you wrote can name it: neither the prompt nor the model can.
- **The model reports done.** Every run asks the model to put `LOOP_DONE` on a line of its own when nothing more needs
  doing; the word inside a sentence does not count.
- **A limit is reached:** **Most runs** or **Most minutes** (active time; waiting for `/loop continue` is not counted).
- **You interrupt.** Interrupting (or `/loop stop` from another message) cancels the run in progress and starts no more.
- **A run fails or is refused.** The loop ends with the reason; nothing is retried.

## Settings (Settings > Plugins)

| Setting                         | Default  | Meaning                                                                                                                                                       |
| ------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Most runs                       | 10       | 1 to 200                                                                                                                                                      |
| Most minutes                    | 60       | 1 to 720                                                                                                                                                      |
| Stop when this command succeeds | none     | Words split on spaces, quotes group a word, e.g. `npm test --silent`                                                                                          |
| Check timeout (seconds)         | 60       | A check still running then is killed and counts as not passing                                                                                                |
| Between runs                    | continue | `continue`: the next run is told how the last answer ended; `repeat`: the same prompt, nothing added; `confirm`: pause after every run until `/loop continue` |

## What a loop may do

Each run is a `model.submit` with `admission: read-only`: the model can read, search and answer, but cannot edit, write,
run commands or call tools that change things, and nothing is approved on your behalf. The runs appear in the session
like any turn and use the profile's selected model. A loop that needs to change files has to be run by hand, one prompt
at a time.

State: a paused loop is kept in `paused.json` in the package's data folder. A loop that is running is not kept: if the
runtime stops, it ends.
