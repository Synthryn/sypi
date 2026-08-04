# sypi-plan

Consolidated planning + task-board package. `/plan` drafts a reviewed step
list that becomes the task board; `/tasks` browses and edits that board.
Both slash commands, both model tools (`plan`, `tasks`), and the markdown
task store ship in this one optional package — extensions never depend on
each other, so the former sypi-tasks runtime is inlined under `tasks/`.

## /plan — plans that seed the board

SyPi's baseline has no `/plan`, so this sanctioned command adds one: for a
multi-step task the agent drafts a numbered plan with `plan op:draft` (which
writes nothing), the human reviews and edits the steps inline via `/plan`
(edit/add/delete), and only on approval are the steps materialized as tasks
on the markdown board — an approved plan literally becomes the todo list.
The review board shows the step list (the task list it will generate) and a
footer saying approval writes them as tasks; `approve` then seeds one task
per step and reports the ids (`plan approved — N tasks seeded on the
board: T-001, …`). Approval is the user's alone: the tool has no approve op,
and `/plan approve` is the headless form of the same human decision;
`/plan clear` discards a draft. The extension is deterministic: it parses,
stores, renders, and writes; the drafting itself is the model's own turn (no
extra LLM call). While a draft awaits approval a `tool_call` gate
(`gate.ts`) enforces the restriction in code: file-mutating tools are
blocked outright and a bash command is blocked when the sandbox write scan
flags a write target, so read-only exploration stays available. The mode's
token cost is metered: every text the mode injects (draft results, block
reasons, guidance) is estimated and accumulated, reported in tool `details`
and on clear, alongside the standing tool-description cost. Plan state and
the meter live in session entries and survive resume. The recommended
threshold for when to plan is read from the active profile's
`plan.minSteps` (default 3).

## /tasks — the markdown board

Native markdown task store, repo-agnostic: it interops with an existing
in-repo `.ordna`/`tasks` source when present, else keeps per-repo state
under `~/.sypi`. One `tasks` tool (`op: list|show|create|move|assign|
commit|reconcile`) plus the `/tasks` command: bare `/tasks` opens the
editable board (enter show, `c` create, `e` edit, `m` move, `a` assign),
`/tasks board` renders the read-only themed Kanban, and the remaining
subcommands keep the flag grammar. Ids are prefix-agnostic (T-/MEM-/J-…);
`depends_on` edges hide blocked tasks until their dependencies clear.

Tasks land in the repo's task dir when one exists, else a per-repo store
under `~/.sypi/tasks/`. Neither this package nor any other is required by a
zero-extension SyPi runtime.
