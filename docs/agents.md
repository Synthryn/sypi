# Agents (subagents & roster)

`jardopi-subagents` gives you Claude-Code-style background subagents plus a full
role-roster system, all through one `agent` tool (`op: spawn|list|status`) and a single
`/agents` picker.

## Agent definition files

An agent is a markdown file with YAML frontmatter and a prompt body. Three scopes merge,
**later winning on name collision** (`project > user > repo`):

1. **bundled `<ext>/agents/<role>.md`** — the built-in roster, inside the extension's own
   subtree. Edit here to change a built-in.
2. **`~/.pi/agent/agents/*.md`** — user overrides/additions (Pi's native user agents dir).
3. **`<cwd>/.pi/agents/*.md`** — project overrides (Pi's native project agents dir, loaded
   whenever it exists in a trusted project).

Frontmatter fields: `name` (required), `description` (required, a when-to-use
one-liner), `tools` (comma-separated or YAML list; **enforced** on the child via
`pi --tools`; omit = inherit Pi's full toolset), `spawns` (agents this one may delegate
to via the `agent` tool; omit = no delegation), `model` (`provider/model`, alias-aware),
`effort` (`off`..`max`), `fallback` (ordered `provider/model[@effort]` list). There is
deliberately no `permissions:` field — subagent constraints are pure tool allowlists,
decoupled from the profile permission rulesets in [`permissions.md`](./permissions.md).

## The 14-role roster

`general`, `orchestrator`, `planner`, `execution`, `deep-frontend`, `deep-backend`,
`reviewer`, `quick`, `bulk`, `codebase-search`, `repo-analyst`, `docs-research`,
`debug-oracle`, `git-glue` — each with least-privilege tools and a caveman-compressed
role prompt.

### Reviewer contract (enforced in code)

- **Cross-vendor, always.** The def's own configured cross-vendor chain wins first
  (e.g. a preset's OpenRouter reviewer or a roster edit); the built-in pick (e.g. Sol
  reviews Claude, Sonnet reviews GPT/Grok, chosen against the live session's vendor) is
  the final fallback.
- **Never same-vendor** — errors instead of silently collapsing to the same provider.
  **Never `max` effort** — clamped to `high`.
- The reviewer output template: one `Review: <what was reviewed>` line, then
  `<file>:<line> — <severity> — <problem> → <fix>` per finding (most severe first, or
  "no findings"), then `VERDICT: approve | needs-work`.

## `/agents` — the picker

`/agents` is a single anchored picker (in place of the editor, like native `/model`).
Rows = the active roster's agent defs, subtitle = each def's description + resolved
model, the currently-active agent marked `*`. Footer hint: `enter use · b task · e edit ·
esc close`.

- **Enter — use ("become")**: the main session adopts the hovered agent as its active
  persona. It resolves and applies the agent's **model + effort** to the live session
  (via the same auth-aware resolution a real spawn uses, so it adopts a model that
  actually runs), and the agent's system prompt is appended to every turn's system
  prompt for the rest of the session. This applies to every agent, including the neutral
  `general` default (its persona prompt stays light — it injects nothing). `general` is
  reset every `session_start`. The statusline shows the active agent as `(agents) <name>`.
- **b — background task**: prompts for a task and spawns the hovered agent as a
  background worktree child (same resolve → cost-gate → spawn path as the `agent` tool's
  `op:spawn`).
- **e — edit**: opens the hovered agent's editor directly — per-agent model + effort +
  custom models, persisted per profile in `~/.pi/agent/jardopi/subagents.json`.

Each `spawn` isolates a git worktree (`git worktree add --detach`) and tracks the child
in a footer pill (`(idle) N agents` running, `(needs approval)` needs approval). Non-interactive contexts
(no TUI) print the active agent + the roster table instead of opening the picker.

## `/ultracode`

A session-scoped orchestration toggle (default **off**, resets to off every session).
While on, a system-prompt directive steers the main model to decompose substantive
requests and fan them out through the `agent` tool (parallel spawns for independent
work, an implement-then-review chain for hard/risky work), staying inline only for
trivial turns. Thinking level is also bumped to `xhigh` while on and restored on toggle
off.

- `/ultracode` — toggle
- `/ultracode on|off|status` — explicit
