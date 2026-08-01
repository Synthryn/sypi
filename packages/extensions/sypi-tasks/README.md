# sypi-tasks

Native markdown task store — repo-agnostic, so orchestration features work in any repo without adopting ordna. One `tasks` tool (`op: list|show|create|move|assign|commit|reconcile`) plus one command: bare `/tasks` opens the editable board — a **centered** two-pane card (Convention-A): the task list on the left, the hovered task's detail (title, status, priority, assignee, tags, deps, a body preview) on the right so editing has context, collapsing to a vertical stack on narrow terminals. Keys: enter show, `c` create with title+priority, `e` inline field edit (title/description/priority/tags/status/assignee via anchored submenus + input), `m` move via a status picker, `a` assign. `/tasks board` renders the themed read-only Kanban, and the other subcommands keep the flag grammar. `/board` remains only as a back-compat stub that points at `/tasks`.

**Store detection (`store.ts`), per repo, never forced into the tree:**

1. **interop** — an existing in-repo source: `.ordna/config.yaml` at or above the session cwd (its config drives statuses / `idPrefix` / zero-pad), or a bare `tasks/` dir holding task-shaped files (default config). Read and written in place, byte-compatible with ordna so an existing ordna repo opens unchanged. The repository’s own `tasks/` directory is gitignored.
2. **native** — no in-repo source → a per-repo store under `~/.sypi/tasks/<basename>-<8hex sha256>/`. The working tree is never touched.

**Prefix-agnostic ids.** `T-`, `MEM-`, `J-…` all list, parse, and look up (case- and zero-pad-insensitive); new tasks created by the tool take the config's `idPrefix`, but every existing prefix is honored — the system never assumes `T-NNN`.

**Dependency edges.** A task with unmet `depends_on` (any dependency not yet at the terminal status — the last configured one, e.g. `done`) is **blocked** and hidden from `tasks op:list` and the boards until it clears; `list` notes the hidden count, and `op:show` still reveals a blocked task and names its blockers. A dependency on a missing id never blocks (no dangling-edge deadlock).

**Reconciliation (`op: reconcile`).** A deterministic, zero-LLM sweep of the board against git ground truth — the `.md` `status:` field is always truth, git is the lagging view (with `storage: file`, the markdown _is_ the store, so there is no ordna index to drift). It flags two things: **stale** — an open (non-terminal) task whose id appears in a commit subject, so the change shipped but the board was never closed (ids are matched prefix-agnostically, T-/MEM-/J-…, and intersected with actual open ids, so a spurious `UTF-8`-style match never flags anything); and **divergent** — a task whose working-tree `status:` disagrees with the committed copy at `HEAD`, so the shared board lags the local truth. Staleness runs wherever git history is reachable; divergence only in interop mode (a native store lives outside the repo). No git, no `HEAD`, or an unknown path degrades to "nothing to report" rather than throwing. `/tasks reconcile` surfaces the same sweep.

**`/tasks board`** renders a terminal Kanban computed from the markdown — one column per configured status, one compact card per visible task (`T-001 !! Title`, with the assignee tucked dim on the right when it fits), a footer for any blocked/unreadable tasks. It is painted entirely with sypi theme tokens (never hardcoded colours) and floated in a **centered** frame over the transcript (Convention-A); any key dismisses it. The rendering is entirely our own — no ordna code is vendored. Non-interactively (`/tasks board` with no TUI, or the tool) it degrades to a plain-text dump.

The package reader/writer (`store.ts`, `config.ts`, `frontmatter.ts`, `yaml.ts`,
`board.ts`) hand-rolls its bounded markdown/frontmatter/YAML subset and obtains
native state paths through the public extension SDK. `commit` git-commits an
interop `tasks/` dir; it is a no-op for a native store outside the repo. Format
round-trips ordna task files byte-for-byte.
