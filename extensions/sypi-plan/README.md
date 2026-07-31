# sypi-plan

Editable plan preview that becomes the task list. SyPi's baseline has no `/plan`, so
this sanctioned command adds one: for a multi-step task the agent drafts a
numbered plan with `plan op:draft` (which writes nothing), the human reviews and
edits the steps inline via `/plan` (edit/add/delete), and only on approval are
the steps materialized as tasks in the same on-disk shape sypi-tasks
reads, so an approved plan literally becomes the todo list. Approval is the
user's alone: the tool has no approve op, and `/plan approve` is the headless
form of the same human decision; `/plan clear` discards a draft. The extension
is deterministic: it parses, stores, renders, and writes;
the drafting itself is the model's own turn (no extra LLM call). While a draft
awaits approval a `tool_call` gate (`gate.ts`) enforces the restriction in
code: file-mutating tools are blocked outright and a bash command is blocked
when the sandbox write scan flags a write target, so read-only exploration
stays available. The mode's token cost is metered: every text the mode injects
(draft results, block reasons, guidance) is estimated and accumulated, reported
in tool `details` and on clear, alongside the standing tool-description cost.
Plan state and the meter live in session entries and survive resume;
tasks land in the repo's task dir when one exists, else a per-repo store under
`~/.sypi/tasks/`. The recommended threshold for when to plan is read from the active
profile's `plan.minSteps` (default 3).

The subsystem itself is core: `core/plan.ts` holds the step model, the render,
the threshold, and `approvePlan`; `core/taskstore.ts` holds the task-file writer,
which reproduces the task format rather than importing sypi-tasks. This
extension is the surface half — the tool, the `/plan` command, the review board,
and persisting the draft across a resume.
