# Experiments (optional)

`@sypi/experiments` is separately installed; core neither imports nor bundles it. It gives the agent an
autonomous optimisation loop over a git repository: change code, run a fixed benchmark, read a metric,
then keep the change (a commit) or throw it away (files put back), run after run, with every result
remembered. It is meant for "make this faster / smaller / more accurate" work where a number says whether
an idea helped.

## The loop

1. `experiments.init`: a name, the benchmark `command` (run through the shell, from the workspace) that
   prints `METRIC <name>=<number>` lines, the primary `metric` and its `direction` (lower or higher is
   better). Optional `goal`, `scopePaths`, `offLimits`, `maxRuns`. It switches to a branch
   `experiments/<name>` and needs a clean tracked tree.
2. `experiments.run`: runs the benchmark once and waits. Returns the metric, other `METRIC` lines, `ASI
key=value` notes the benchmark printed, the exit code, the end of the output, the files changed since
   the last kept run and any scope deviations. The run stays pending until it is logged.
3. `experiments.log`: `keep` commits exactly the changed files (`experiment(#3): <what>` with the metric
   and notes in the body); `discard` (the metric did not improve), `crash` (the benchmark failed) and
   `checks_failed` (the agent's own validation failed) put the files back as the last commit has them
   and delete files the run created. The result carries the best metric, the change from the baseline in
   percent and a **confidence** score: the improvement as a multiple of the noise floor (the median
   absolute deviation of the segment's metrics, from three runs on).

Around it: `experiments.results` (a table of the runs), `experiments.notes` (a durable playbook and an
ideas backlog; `finish: true` ends the session) and `/experiments`.

## Honesty tools

- **Segments.** The command, metric and direction are fixed within a segment. Changing the benchmark needs
  `experiments.init` with `newSegment: true`, which starts a fresh baseline. Earlier segments stay in
  `experiments.results`.
- **Scope.** Edits are never blocked. Files outside `scopePaths` or inside `offLimits` (folders, files or
  `*` / `**` globs) are recorded as deviations on the run; keeping one without a `justification` is
  flagged in every later request.
- **Flagging.** `experiments.log` takes `flagRuns` (+ `flagReason`) to mark earlier runs that look
  reward-hacked: flagged runs leave the baseline and best-metric maths.
- A kept run whose metric is worse than an earlier kept run is accepted but warned about.

## What the model is told

While a session is active and `injectState` is on, each model request gets one note (at most 3500
characters): the goal, the fixed benchmark, baseline, best and confidence, a pending unlogged run, the last
`recentInPrompt` runs, the playbook and the ideas backlog. It keeps a long loop from losing its place across
compaction. Stopping the session (below) or turning the plugin off removes it.

## `/experiments [stop|resume]`

A panel: a badge row (running or stopped, branch, segment, kept/total), the goal and standing, a progress
bar against the run limit, a table of the newest runs (status, metric, change from the baseline, what,
commit), the notes and ideas, and **Stop the session** / **Resume the session** / **Refresh** buttons.
Stopping is yours: the agent is no longer told about the session and `experiments.run` is refused until you
resume. The agent has no tool to resume, only `finish`.

## Consent

`experiments.init` asks on every call (it fixes a command the loop will run). `experiments.run` and
`experiments.log` go through the host's ordinary plugin approval; grant them for the session to let a loop
run unattended. `experiments.results` and `experiments.notes` are read-only (they change only the plugin's
own state). The panel buttons are your own action. The benchmark runs with a fixed environment (not the
runtime's variables; `PATH` has `node_modules/.bin`, then `path`, then the usual install folders) and
`EXPERIMENT_RUN` / `EXPERIMENT_SEGMENT` set.

## Limits worth knowing

- One session per workspace, kept in the plugin's data folder; it survives restarts. Starting a session
  with another name replaces it.
- A benchmark must finish within the call's own deadline (and `timeoutSeconds`): there is no background
  mode. It runs in its own process group; a timeout, a cancelled call and plugin shutdown stop all of it.
- Pre-existing untracked files are never committed, reverted or deleted.
- Needs `git` on the path and a repository with at least one commit. Not for Windows.
- Reverting uses git (`checkout`, `rm`) on the paths the run changed. Work you leave uncommitted in tracked
  files is refused at `init` (see `allowDirty`).

## Settings

Profile editor, Plugins, Review package settings; every field is optional.

| Setting           | Default        | Meaning                                                                                   |
| ----------------- | -------------- | ----------------------------------------------------------------------------------------- |
| `enabled`         | `true`         | Turn the tools and the request note off without removing the plugin.                      |
| `branchPrefix`    | `experiments/` | Prefix of the branch a new session works on.                                              |
| `createBranch`    | `true`         | Switch to that branch; off works on the current one.                                      |
| `allowDirty`      | `false`        | Accept uncommitted tracked changes at `init` (they are committed or reverted with a run). |
| `revertOnDiscard` | `true`         | Put files back on discard, crash and checks_failed; off leaves them for the agent.        |
| `skipHooks`       | `false`        | Commit kept runs with `--no-verify`.                                                      |
| `commitPrefix`    | `experiment`   | Start of every kept run's commit subject.                                                 |
| `timeoutSeconds`  | `600`          | Longest a benchmark may run (1 to 3600).                                                  |
| `outputBytes`     | `6000`         | End of the output given back to the model (500 to 8000).                                  |
| `maxRuns`         | `0`            | Runs per session before `experiments.run` refuses; 0 is no limit.                         |
| `injectState`     | `true`         | Tell each request the state of an active session.                                         |
| `recentInPrompt`  | `5`            | Recent runs listed in that note (0 to 20).                                                |
| `runsShown`       | `12`           | Runs drawn in the panel, newest first.                                                    |
| `path`            | `[]`           | Absolute folders searched for programs before the usual ones.                             |
