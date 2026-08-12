# Run work in subagents

A subagent is a background child session that does one piece of work with its own model, effort, and tool list. Type `/agents` to pick one and start it.

```
/agents
```

The roster board opens over the transcript. The left pane lists every agent. The right pane shows the selected agent's description, model, effort, tools, and source. The legend reads:

```
enter use · b task · e edit · q/esc close
```

`/agents` comes from `sypi-subagents`, a core extension. It is already loaded. Do not install it.

## What a subagent is

SyPi starts a second `sypi` run for each subagent. The child runs with this command line, filled in from the agent definition:

```
sypi --mode json -p --no-session --profile <calling-profile> --model <model> --thinking <effort> --tools <list>
```

The `--tools` list is the child's whole tool surface. The host enforces it. The
child also receives the calling profile's name, revision, and runtime
generation, so it cannot silently continue under a profile that its parent has
left. The child's system prompt states the list and tells it to ignore any
other tool a note in the repository offers.

A child runs in the repository by default. Pass `worktree:true` on a spawn to give it a dedicated `git worktree` instead.

## When to use a subagent

Use one when the work is separable from the turn you are in:

- Independent pieces you want to run at the same time.
- A search or an analysis whose output you want, not its transcript.
- A review of a change by a different model than the one that wrote it.

Stay inline for a one-line fix. The spawn costs a process start and a fresh context.

## The agents that ship

Fourteen roles ship with SyPi. Each is a Markdown file with frontmatter and a prompt.

| Agent             | What it does                                               | Tools                                                                                                                                            |
| ----------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `general`         | Answer, investigate, or change code — the everyday default | `read`, `grep`, `find`, `ls`, `bash`, `edit`, `write`, `web`, `tasks`, `code_intel`, `codegraph`, `ast_edit`, `memory`, `scratch`, `apply_patch` |
| `orchestrator`    | Coordinate a multi-step job by delegating the pieces       | `read`, `grep`, `find`, `agent`, `tasks`, `memory`                                                                                               |
| `planner`         | Break a hard task into an ordered plan before building     | `read`, `grep`, `find`, `ls`, `codegraph`                                                                                                        |
| `execution`       | Build or change code end-to-end                            | `read`, `grep`, `find`, `ls`, `edit`, `write`, `bash`, `code_intel`, `ast_edit`, `apply_patch`                                                   |
| `deep-frontend`   | Hard UI work where layout and interaction matter           | `read`, `grep`, `find`, `ls`, `edit`, `write`, `bash`, `code_intel`, `ast_edit`, `apply_patch`                                                   |
| `deep-backend`    | Hard backend work with tricky invariants                   | `read`, `grep`, `find`, `ls`, `edit`, `write`, `bash`, `code_intel`, `ast_edit`, `apply_patch`, `debug`                                          |
| `reviewer`        | Cross-vendor review gate before merging a diff             | `read`, `grep`, `find`, `bash`, `slop`, `code_intel`                                                                                             |
| `quick`           | One small, obvious edit                                    | `read`, `edit`, `apply_patch`                                                                                                                    |
| `bulk`            | Apply one repetitive pattern across many files             | `read`, `grep`, `find`, `ls`, `edit`, `write`, `bash`, `ast_edit`, `apply_patch`                                                                 |
| `codebase-search` | Locate a symbol, file, or definition                       | `read`, `grep`, `find`, `codegraph`                                                                                                              |
| `repo-analyst`    | Architecture and data-flow questions spanning files        | `read`, `grep`, `find`, `ls`, `codegraph`, `code_intel`                                                                                          |
| `docs-research`   | Look up external docs the codebase cannot answer           | `read`, `web`, `swagger`                                                                                                                         |
| `debug-oracle`    | Last-resort deep debugging for a stubborn bug              | `read`, `grep`, `find`, `bash`, `debug`, `code_intel`, `codegraph`, `netpeek`                                                                    |
| `git-glue`        | Write commit messages, PR descriptions, or changelogs      | `bash`                                                                                                                                           |

`general`, `orchestrator`, and `deep-backend` declare a second tool list for the `work` profile. That list adds the tools that profile turns on, such as `atlassian`, `mysql`, and `swagger`.

Only `orchestrator` carries `delegate: true`, so only `orchestrator` keeps the
`agent` tool. Every other definition, including `general`, has `agent`
stripped from its list. Delegation is an internal capability; General never
asks the user for permission to delegate. If the parent ceiling does not
include delegation, the call is denied with a remedy instead.

## Adopt an agent for your session

Move to a row and press `enter`. The session adopts that agent:

- It sets the session model and effort to the agent's own.
- It appends the agent's prompt to every turn for the rest of the session.
- It restricts your tools to the agent's list, and says so.

SyPi confirms with two notices:

```
persona execution: tools restricted to read, grep, find, ls, edit, write, bash, code_intel, ast_edit, apply_patch
agent: now acting as execution (model xai/grok-4.5, effort high)
```

The statusline's active-subagent segment then shows the name. `general` is the neutral default. Adopting `general` injects no prompt. Every new session starts on `general`.

## Start a background task

Move to a row and press `b`. A prompt card opens with the legend `type the task · enter spawn · q/esc close`. Type the task and press `enter`.

```
spawned agent-1 (execution) — background
```

The agent runs while you keep working. A live strip in the session counts the running children and names the agent you are acting as:

```
you · general · subagents · 2 agents active · alt+a details
```

On a narrow terminal the strip shortens to `you · general · 2 · alt+a open`.

## Watch and control running subagents

Press `alt+a` to open the subagent board. It lists every child of this session, live and settled.

| Key                 | What it does                       |
| ------------------- | ---------------------------------- |
| `↑` `↓`             | Move the focus                     |
| `enter`             | Expand the selected child's output |
| `x`                 | Stop a running child               |
| `m`                 | Merge a settled child's worktree   |
| `p`                 | Prune a settled child's worktree   |
| `r`                 | Rename a child                     |
| `shift+↑` `shift+↓` | Reorder the list                   |
| `q` `esc`           | Close                              |

`m` and `p` refuse while the child still runs:

```
agent still running — merge after it settles
```

## Isolate a subagent in a git worktree

Ask the agent to spawn with `worktree:true` when two children would edit the same files, or when a change is risky. SyPi runs `git worktree add --detach` under:

```
~/.sypi/subagents/<project-slug>/worktrees/<agent-id>-<token>
```

A merge stages everything in the worktree, drops any `node_modules` path, and applies the resulting patch to your repository root. A merge that finds no change reports `merged — no changes`.

If the patch does not apply, SyPi reports `merge conflict — resolve in the worktree, or prune to discard`.

## Bind a subagent to a ticket

Pass `ticket:<id>` on a spawn to bind the child to a task-board ticket. A merge that lands a real change moves that ticket to the board's terminal status. A merge with no change never closes the ticket.

## Turn on orchestration mode

```
/agents ultra
```

Orchestration mode is a session switch. It starts off and resets to off at every session start. While it is on, SyPi appends a directive that tells the model to split substantive requests and fan them out through the `agent` tool, and to run an implement-then-review chain for risky work. It also raises effort to `xhigh`, and restores the previous effort when you turn it off.

```
/agents ultra on
/agents ultra off
/agents ultra status
```

The command is `/agents ultra`. There is no `ultracode` command.

## The `agent` tool

The model reaches subagents through one tool named `agent`. It takes an `op`:

| `op`         | What it does                                                         |
| ------------ | -------------------------------------------------------------------- |
| `spawn`      | Start a child from `name` and `task`. Accepts `worktree`, `ticket`.  |
| `list`       | List the active children.                                            |
| `status`     | Report one child by `id`, with its full answer once it is done.      |
| `wait`       | Block for one child's result. Takes `timeoutS`, default 600.         |
| `cancel`     | Abort one child. It settles as failed and its worktree is discarded. |
| `send`       | Deliver a note the child reads next turn.                            |
| `merge`      | Fold a finished worktree back and prune it.                          |
| `collisions` | Preview which tickets in a batch touch the same files.               |
| `ask`        | Route one clarifying question from a child up to its parent.         |

There is no `prune` op. Prune an abandoned worktree yourself, from the `alt+a` board.

## How SyPi picks a subagent's model

Each definition names a primary `model` and an ordered `fallback` chain. At spawn time SyPi walks that chain and takes the first step whose provider you are signed in to and which is not cooling down after a rate limit.

The roster ships two presets, and each sets a routing policy. The preset named `personal` uses `openrouter-last`, which moves every OpenRouter step to the end of the chain. The preset named `work` uses `openrouter-direct`, which keeps the declared order and points every role at DeepSeek through OpenRouter.

These rules sit on top of the chain:

- **The reviewer rule.** `reviewer` never runs on the same vendor as your session. If your session runs on Anthropic, the reviewer runs on `openai-codex/gpt-5.6-sol`. Otherwise it runs on `anthropic/claude-sonnet-5`. Effort is clamped from `max` down to `high`.
- **The Claude collapse.** If the chain runs out and you are signed in to Anthropic, each role falls back to a fixed Claude model. `reviewer` is excluded, because cross-vendor outranks never failing.
- **The OpenRouter backstop.** If that also fails and OpenRouter is authenticated, the role runs on `openrouter/deepseek/deepseek-v4-flash`, or `deepseek/deepseek-v4-pro` for `deep-frontend`, `deep-backend`, and `debug-oracle`. `reviewer` is excluded here too.

If nothing resolves, the spawn fails with the reason for each step:

```
no available provider for agent "planner" — kimi-coding/k3: not-authed, ...
```

## Change one agent's model or effort

Press `e` on a roster row. The editor writes the per-agent model and effort into the active profile's `subagents` block:

```json
{
  "subagents": {
    "execution": { "model": "anthropic/claude-sonnet-5", "effort": "high" }
  }
}
```

A model naming a provider you are not signed in to is ignored, with a warning, and the role keeps its own default.

Set `subagentPreset` in a profile to pin which roster preset that profile uses. The presets themselves live in `~/.sypi/subagents.json`, keyed by profile name.

## Read the roster without a terminal interface

Outside a terminal interface, `/agents` prints the active agent and the roster instead of opening the board:

```
active agent: general
subagents roster (profile trusted · preset personal · routing openrouter-last)
general: openai-codex/gpt-5.6-terra@medium  fb: minimax/MiniMax-M3 -> kimi-coding/k3 -> ...
orchestrator: openai-codex/gpt-5.6-terra@medium  fb: kimi-coding/k3 -> minimax/MiniMax-M3 -> ...
planner: kimi-coding/k3@xhigh  fb: openai-codex/gpt-5.6-sol@high -> ...
```

`fb:` is the fallback chain, in the order SyPi walks it.

## Where agent definitions live

SyPi reads three places, in this order. Later wins.

1. The bundled roles, compiled into the product.
2. `~/.sypi/subagents/roster/<name>.md` — your own copies, seeded on first run.
3. `<project>/.sypi/agents/<name>.md` — a trusted project's own definitions.

A project supplies definitions only while you trust the project. The tool allowlist is enforced for a project definition exactly as it is for your own.

## A subagent is not a skill

A subagent is a separate session with its own model and its own tools. A skill is a file of instructions that the agent in your session reads when the task matches. Use a subagent to move work off your turn. Use a skill to change how the work is done.

## If a spawned child asks for permission

The child's permission request comes to you as the shared `tool request` board:

```
Subagent execution — allow `npm test`?
allow once · deny once · always allow · always deny
```

`allow once` and `deny once` affect only the current runtime. `always allow`
and `always deny` write a rule in the active profile's permission namespace.
Safety floors and the parent/child ceiling still win over that rule.

The child's status becomes `needs-approval` while it waits. Every failure path denies. If SyPi cannot reach your session to ask, the answer is deny.

## If a roster file names a tool that does not exist

SyPi prints a diagnostic and keeps going:

```
roster: execution.md — unknown tool "edti"
```

Fix the `tools:` line in the file. A malformed definition is skipped, never fatal.

## If your edits to a roster file get overwritten

They do not. SyPi records the bytes it seeded in `~/.sypi/subagents/roster/.seed-hashes.json`. Once a file differs from what was seeded, SyPi marks it `edited` and never writes it again. Delete the file to get the bundled version back on the next start.

## Next

- [Write a subagent](../build/write-a-subagent.md) — the frontmatter fields and how to add your own definition
- [Add a skill](add-a-skill.md) — reusable instructions for a recurring task
- [Change how hard the model thinks](../session/change-the-effort.md) — what the seven effort levels mean
