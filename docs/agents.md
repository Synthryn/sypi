# Agents (subagents & roster)

`jardopi-subagents` provides background subagents and a role-roster, all through one
`agent` tool (`op: spawn|list|status`) and a single `/agents` picker.

## Agent definition files

An agent is a markdown file with YAML frontmatter and a prompt body. Three scopes merge,
**later winning on name collision** (`project > user > repo`):

1. **bundled `<ext>/agents/<role>.md`** — the built-in roster inside the extension's
   subtree. Edit here to change a built-in.
2. **`~/.pi/agent/agents/*.md`** — user overrides/additions (Pi's user agents dir).
3. **`<cwd>/.pi/agents/*.md`** — project overrides (Pi's project agents dir, loaded
   whenever it exists in a trusted project).

Frontmatter fields:

- `name` (required)
- `description` (required — a when-to-use one-liner)
- `tools` (comma-separated or YAML list; **enforced** on the child via `pi --tools`;
  omit to inherit Pi's full toolset)
- `spawns` (agents this one may delegate to; omit = no delegation)
- `model` (`provider/model`, alias-aware)
- `effort` (`off`..`max`)
- `fallback` (ordered `provider/model[@effort]` list)

There is no `permissions:` field — subagent constraints are pure tool allowlists,
separate from the profile permission rulesets in [`permissions.md`](./permissions.md).

## The 14-role roster

`general`, `orchestrator`, `planner`, `execution`, `deep-frontend`, `deep-backend`,
`reviewer`, `quick`, `bulk`, `codebase-search`, `repo-analyst`, `docs-research`,
`debug-oracle`, `git-glue` — each with least-privilege tools and a focused role prompt.

### Reviewer contract (enforced in code)

- **Cross-vendor, always.** A def's own configured cross-vendor chain wins first; the
  built-in pick (a reviewer from a different vendor than the live session's model) is the
  final fallback.
- **Never same-vendor** — errors instead of collapsing to the same provider.
  **Never `max` effort** — clamped to `high`.
- Output template: one `Review: <what was reviewed>` line, then
  `<file>:<line> — <severity> — <problem> → <fix>` per finding (most severe first, or
  "no findings"), then `VERDICT: approve | needs-work`.

## `/agents` — the picker

A single anchored picker (like native `/model`). Rows = the active roster's agent defs,
subtitle = each def's description + resolved model, the active agent marked `*`. Footer:
`enter use · b task · e edit · esc close`.

- **Enter — use ("become")**: the main session adopts the hovered agent as its persona,
  applying its resolved **model + effort** to the live session and appending its system
  prompt to every turn for the rest of the session. Applies to every agent, including the
  neutral `general` default (which injects nothing); `general` resets every
  `session_start`. The statusline shows `(agents) <name>`.
- **b — background task**: prompts for a task and spawns the hovered agent as a
  background child (same resolve → cost-gate → spawn path as the `agent` tool's
  `op:spawn`).
- **e — edit**: opens the hovered agent's editor. Per-agent model + effort persist to the
  profile's `subagents` block; custom models and the active preset stay in the
  per-extension `~/.pi/agent/jardopi/subagents.json` store.

By default a spawned child runs in place in the repo; pass `worktree:true` on `op:spawn`
to isolate it in a dedicated `git worktree add --detach` for parallel or risky edits you
merge back. Running children show in a footer pill (`(idle) N agents`,
`(needs approval)`). Non-interactive contexts (no TUI) print the active agent and the
roster table instead of opening the picker.

## `/ultracode`

A session-scoped orchestration toggle (default **off**, resets every session). While on, a
system-prompt directive steers the main model to decompose substantive requests and fan
them out through the `agent` tool — parallel spawns for independent work, an
implement-then-review chain for hard/risky work — staying inline only for trivial turns.
Thinking level is bumped to `xhigh` while on and restored on toggle off.

- `/ultracode` — toggle
- `/ultracode on|off|status` — explicit
