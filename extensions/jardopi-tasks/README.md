# jardopi-tasks

Native markdown task store, in-pi (T-209) — repo-agnostic, so orchestration features work in any repo without adopting [ordna](https://github.com/FreHilm/ordna). One `tasks` tool (`op: list|show|create|move|assign|commit`) plus two commands: `/tasks` (the action board + flag grammar) and `/board` (a themed read-only Kanban).

**Store detection (`store.ts`), per repo, never forced into the tree (L3):**

1. **interop** — an existing in-repo source: `.ordna/config.yaml` at or above the session cwd (its config drives statuses / `idPrefix` / zero-pad), or a bare `tasks/` dir holding task-shaped files (default config). Read and written in place, byte-compatible with ordna so existing ordna/backlog.md repos open unchanged. This is the deliberate ordna exception to CLAUDE.md §1 (the repo's own `tasks/` is gitignored, not agent cruft).
2. **native** — no in-repo source → a per-repo store under `~/.pi/agent/jardopi/tasks/<slug>/`. The working tree is never touched.

**Prefix-agnostic ids.** `T-`, `MEM-`, `J-…` all list, parse, and look up (case- and zero-pad-insensitive); new tasks created by the tool take the config's `idPrefix`, but every existing prefix is honored — the system never assumes `T-NNN`.

**Dependency edges.** A task with unmet `depends_on` (any dependency not yet at the terminal status — the last configured one, e.g. `done`) is **blocked** and hidden from `tasks op:list` and `/board` until it clears; `list` notes the hidden count, and `op:show` still reveals a blocked task and names its blockers. A dependency on a missing id never blocks (no dangling-edge deadlock).

**`/board`** renders a terminal Kanban computed from the markdown — one column per configured status, one compact card per visible task (`T-001 !! Title`), a footer for any blocked/unreadable tasks. It is painted entirely with jardopi theme tokens (never hardcoded colours) and mounted in place of the editor (Convention-A); any key dismisses it. Modeled on ordna's board, but our own rendering — no ordna code is vendored. Non-interactively (`/board` with no TUI, or the tool) it degrades to a plain-text dump.

The bundled reader/writer (`store.ts`, `config.ts`, `frontmatter.ts`, `yaml.ts`, `board.ts`) is dependency-free (L7): the markdown/frontmatter/YAML subset is hand-rolled, JSON state uses `jardopi-core`. `commit` git-commits an interop `tasks/` dir; it is a no-op for a native store (which lives outside the repo). Format round-trips ordna task files byte-for-byte.
