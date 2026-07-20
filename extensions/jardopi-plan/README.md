# jardopi-plan

Editable plan preview that becomes the task list (T-231). Pi has no `/plan`, so
this sanctioned command adds one: for a multi-step task the agent drafts a
numbered plan with `plan op:draft` (which writes nothing), the human reviews and
edits the steps inline via `/plan` (edit/add/delete), and only on approval are
the steps materialized as tasks in the same on-disk shape jardopi-tasks (T-209)
reads, so an approved plan literally becomes the todo list. Approval also works
headlessly through `plan op:approve` or `/plan approve`; `/plan clear` discards a
draft. The extension is deterministic — it parses, stores, renders, and writes;
the drafting itself is the model's own turn (no extra LLM call, no standing
per-turn hook). Plan state lives in session entries (L3) and survives resume;
tasks land in the repo's task dir when one exists, else a per-repo store under
`~/.pi`. The recommended threshold for when to plan is read from the active
profile's `plan.minSteps` (default 3). Because L1 forbids importing another
extension, the task-file writer here mirrors T-209's format locally; promoting
that write path into `jardopi-core` would remove the duplication.
