# Run work in subagents

A subagent is a background child session with its own model, effort, prompt,
tool ceiling, and optional git worktree. Type `/agents` to open the shared
roster board.

```
/agents
```

The board is the control surface for the session. Select a role to adopt it,
press `b` to start a background task, or press `e` to edit its model and
effort. The board keeps one list, one detail pane, and one legend across
keyboard and pointer input. On narrow terminals it stacks the detail below
the list.

## What a subagent is

SyPi starts a child session using the selected role's definition. The child
inherits the calling profile and receives only the tools named by that
definition. The host enforces that ceiling; a prompt or repository file cannot
grant the child another tool.

A child runs in the repository by default. Set `worktree:true` when the child
will edit files that should be reviewed or merged separately:

```
agent({
  op: "spawn",
  name: "builder",
  task: "implement the parser change and add focused tests",
  worktree: true,
  ticket: "PARSER-42"
})
```

Use one ticket per active child. SyPi rejects duplicate ticket ownership and
limits the default active batch to eight children. Both limits are safeguards
against overlapping edits, provider exhaustion, and an unreviewable board.

## The built-in roles

The built-in roster has five roles. Their definitions are deliberately small;
the role describes the job and the tool ceiling, while the active profile
chooses the model and effort.

| Role           | Use it for                                              | Default tool shape                            |
| -------------- | ------------------------------------------------------- | --------------------------------------------- |
| `scout`        | Locate symbols, trace callers, or make a tiny safe edit | read/search and small edits                   |
| `builder`      | Make one focused change and prove it                    | read/search, edit, and shell checks           |
| `specialist`   | Solve one hard or risky problem end to end              | broad code inspection, edit, and shell checks |
| `generalist`   | Own ordinary work across the codebase                   | broad code inspection, edit, and shell checks |
| `orchestrator` | Split independent work, delegate, and verify            | read/search, `agent`, task board, and memory  |

Only `orchestrator` can delegate. It can spawn `scout`, `builder`,
`specialist`, or `generalist`, but it still owns the final verification. A
child cannot silently create another delegation path by editing its own
prompt.

## When to use one

Use a child when the work is separable from the current turn:

- independent investigations or implementation lanes;
- a focused change that benefits from a fresh context;
- a cross-model review of work another child produced.

Stay inline for a one-line fix. A child has a process and context cost, so
parallelism should buy independent progress rather than duplicate ownership.

For a deliberate three-model review, assign distinct tickets to Sol, Terra,
and Luna-backed roles, give each one a different question, then let the
orchestrator consolidate only after all three return evidence. Model aliases
are resolved at launch: `Sol`, `Terra`, and `Luna` map to the configured
OpenAI-compatible models and still follow the active profile's authentication
and fallback policy.

## Adopt a role

Select a role and press `enter`. SyPi applies that role's model, effort, prompt,
and tool ceiling to the current session. The roster remains the source of
truth; adopting a role does not create a second copy of the board.

The active role is shown in the session status line. To return to ordinary
session behavior, select the role that matches the profile's normal default.

## Start and monitor background work

Move to a role and press `b`, enter a task, and confirm. The child appears in
the session's live strip. Open the child board with `alt+a`.

| Key                       | Action                                |
| ------------------------- | ------------------------------------- |
| `up` / `down`             | Move focus                            |
| `enter`                   | Open the selected child's output      |
| `x`                       | Stop a running child                  |
| `m`                       | Merge a settled isolated worktree     |
| `p`                       | Prune a settled isolated worktree     |
| `r`                       | Rename a child for the current board  |
| `shift+up` / `shift+down` | Reorder the board                     |
| `q` / `esc`               | Close the board or return from output |

The same actions are available through pointer targets. A child that needs
permission is visibly marked as waiting for approval. If the permission hook
fails, SyPi denies the request rather than leaving the child blocked.

The monitor shows the latest activity, tool-call count, task, elapsed time,
terminal result, and a truthful empty state. A failed action remains visible
with its reason so the next operation is clear.

## Worktrees, tickets, and shutdown

`worktree:true` creates a detached worktree below the SyPi state directory. A
settled child can be merged or pruned from the board. A merge conflict keeps
both the worktree and the result available for resolution.

By default, explicit cancellation discards the cancelled isolated worktree
after the child settles; enable `preserveCancelledWorktrees` when cancelled
edits need review. Session shutdown is different: it cancels live children and
waits briefly for them to report, but preserves isolated worktrees. Unreviewed
edits must never disappear merely because the parent session closed.

## Customize orchestration

Open `/settings`, choose `profiles`, and edit the `orchestration`, `lifecycle`,
`monitor`, and `safety` rows. These settings are stored with the active profile
and are read when a child starts, so changing them does not require a restart:

| Setting                      |  Default | Effect                                              |
| ---------------------------- | -------: | --------------------------------------------------- |
| `maxConcurrent`              |      `8` | Maximum running or approval-blocked children        |
| `defaultWorktree`            |  `false` | Use an isolated worktree when `worktree` is omitted |
| `shutdownWaitMs`             |   `5000` | Grace period for children during shutdown           |
| `waitTimeoutMs`              | `600000` | Default and maximum `agent op:wait` duration        |
| `monitorRefreshMs`           |    `500` | Live monitor repaint interval                       |
| `preserveCancelledWorktrees` |  `false` | Keep cancelled isolated edits for review            |
| `activityTailLines`          |     `40` | Recent activity lines retained per child            |

The Settings board offers safe presets; advanced users can use the same keys in
the active profile's `subagents` settings block. Values are clamped to safe
bounds, and malformed values fall back to defaults. An explicit
`worktree:true` or `worktree:false` on `agent op:spawn` always overrides the
default workspace setting.

## Model routing

The roster has two seeded presets:

- `personal` uses `openrouter-last`, so direct providers are tried before an
  OpenRouter fallback;
- `work` uses `openrouter-direct`, preserving the declared fallback order for
  work sessions.

At launch SyPi resolves aliases, authentication, cooldowns, and fallbacks in
one path. A reviewer is always cross-vendor with the calling session and its
effort is capped at `high`. If no step is available, the spawn fails with each
candidate's reason instead of silently switching to an unrelated model.

The active profile may override a role's model and effort. Provider credentials
remain optional for the core product; an unavailable provider produces a
diagnostic and does not prevent the rest of SyPi from starting.

## The `agent` tool

The model-facing surface is one `agent` tool with a discriminated `op`:

| Operation    | Purpose                                                 |
| ------------ | ------------------------------------------------------- |
| `spawn`      | Start a role with a task, optional worktree, and ticket |
| `list`       | List the current board                                  |
| `status`     | Read one child and its result when settled              |
| `wait`       | Wait for a child with a bounded timeout                 |
| `cancel`     | Stop one running child                                  |
| `send`       | Deliver a note to a live child                          |
| `merge`      | Merge a finished isolated worktree                      |
| `collisions` | Check ticket/file overlap before a batch                |
| `ask`        | Route a child question to the parent                    |

Merge and prune are serialized per child. A second finalization request is
rejected while the first is in progress, so two UI paths cannot race a
worktree into a half-merged state.

## Roster files

SyPi loads bundled role definitions, then global user overrides, then a trusted
project override. Project definitions are ignored when the project is not
trusted. The tool allowlist is validated before launch, and malformed roster
files are reported without making the core unavailable.

## Next

- [Write a subagent](../build/write-a-subagent.md) — frontmatter and prompt fields
- [Add a skill](add-a-skill.md) — reusable instructions for recurring work
- [Change how hard the model thinks](../session/change-the-effort.md) — effort levels
