# sypi-plan

Editable plan preview that becomes the task list. Pi has no `/plan`, so
this sanctioned command adds one: for a multi-step task the agent drafts a
numbered plan with `plan op:draft` (which writes nothing), the human reviews and
edits the steps inline via `/plan` (edit/add/delete), and only on approval are
the steps materialized as tasks in the same on-disk shape sypi-tasks
reads, so an approved plan literally becomes the todo list. Approval also works
headlessly through `plan op:approve` or `/plan approve`; `/plan clear` discards a
draft. The extension is deterministic: it parses, stores, renders, and writes;
the drafting itself is the model's own turn (no extra LLM call, no standing
per-turn hook). Plan state lives in session entries (L11) and survives resume;
tasks land in the repo's task dir when one exists, else a per-repo store under
`~/.pi`. The recommended threshold for when to plan is read from the active
profile's `plan.minSteps` (default 3).

The subsystem itself is core: `core/plan.ts` holds the step model, the render,
the threshold, and `approvePlan`; `core/taskstore.ts` holds the task-file writer,
which reproduces the task format rather than importing sypi-tasks (L10). This
extension is the surface half — the tool, the `/plan` command, the review board,
and persisting the draft across a resume.
