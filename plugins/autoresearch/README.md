# Autoresearch

A metric-driven experiment loop. You give a goal, a benchmark command and a metric; the model proposes
changes, the benchmark scores them, and only improvements are kept.

```
/autoresearch start <name> <goal>   approve, then run an experiment
/autoresearch stop                  end the running experiment
/autoresearch status                report the latest experiment and refresh the panel
```

Set the benchmark, metric and caps in the package settings:

| Setting                 | Meaning                                                                                                                                                | Default |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------- |
| Benchmark command       | Run without a shell in the worktree; must exit 0                                                                                                       | none    |
| Metric                  | `regex:<pattern>` (first group, else whole match; last match counts) or `json:<path>` such as `json:stats.p95` (whole stdout or its last line is JSON) | none    |
| Better is               | `min` or `max`                                                                                                                                         | `min`   |
| Most iterations         | agent steps per experiment                                                                                                                             | 10      |
| Most minutes            | wall time per experiment                                                                                                                               | 30      |
| Benchmark timeout       | seconds per benchmark run                                                                                                                              | 300     |
| Use the command sandbox | apply your command rules and command sandbox to the benchmark; turn off when it needs the network or a GPU                                             | on      |

## Install

```sh
sypi --plugin install autoresearch
```

Or open `/plugins` in a session, choose **Autoresearch**, review it and press **Install**. Installing grants nothing by
itself: tools and commands ask for consent. Enable, disable or remove the plugin from `/plugins`.

## Safety

- Each experiment runs only in a linked git worktree on branch `autoresearch/<name>`, created with
  `git worktree add` from your HEAD under the plugin's data directory. Every command that changes files
  or commits first checks that its directory is a linked worktree on an `autoresearch/*` branch and refuses
  otherwise, so your checkout, index and branch are never reset, cleaned, stashed or checked out.
- You approve the benchmark command before every experiment (a confirm dialog).
- The benchmark follows your command rules and, when it is on, your command sandbox: it can write only to
  its worktree, the temp folders and your package caches, and cannot change your repository. The rules are applied once per experiment, which can ask a second question.
- The benchmark gets a minimal environment (`PATH`, `HOME`) and is killed at the per-run timeout.
- Model replies can only write inside the worktree (never `.git`, never outside it).
- Nothing is merged. When the experiment ends, the branch and best commit are reported:
  `git merge autoresearch/<name>`. Remove the worktree yourself with `git worktree remove`.

## How an iteration goes

Baseline run (iteration 0) on the base commit. Then per iteration: the model gets the goal, recent
results and tracked text files (up to 48 KB) and replies with whole replacement files; the benchmark runs;
if the metric beats the best so far, the change is committed on `autoresearch/<name>`, otherwise the
worktree is reset to the last kept commit. Results (iteration, commit, metric, kept/discarded, duration)
are stored per experiment in the data directory (`experiments/<name>/results.jsonl`) and shown with the
best so far in the session panel.

Settings **Token budget** (default 2,000,000; 0: none) and **Cost budget in US dollars** (blank: none) stop an experiment session once its own model turns have used that much; the result line says what it used. Models without a price count tokens only.

## Limits

One model reply per step (no tool loop), whole-file rewrites, metrics read from stdout only, one
experiment at a time.
