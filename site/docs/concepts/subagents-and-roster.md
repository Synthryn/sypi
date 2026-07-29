# Subagents & Roster

`sypi-subagents` provides background subagents and a role roster, all
through one `agent` tool (`op: spawn|list|status|wait|merge|prune|ask`).

## Agent definition files

An agent is a markdown file with YAML frontmatter and a prompt body. Three
scopes merge, **later winning on name collision** (`project > user > repo`):

1. **bundled `core/subagents/agents/<role>.md`** — the built-in roster,
   bundled beside the module that loads it. Edit here to change a built-in.
2. **`~/.pi/agent/agents/*.md`** — user overrides/additions (Pi's user agents
   dir).
3. **`<cwd>/.pi/agents/*.md`** — project overrides (Pi's project agents dir,
   loaded whenever it exists in a trusted project).

Frontmatter fields:

- `name` (required)
- `description` (required — a when-to-use one-liner)
- `tools` (comma-separated or YAML list; **enforced** on the child via
  `sypi --tools`; omit to inherit the full toolset)
- `spawns` (agents this one may delegate to; omit = no delegation)
- `model` (`provider/model`, alias-aware)
- `effort` (`off`..`max`)
- `fallback` (ordered `provider/model[@effort]` list)

There is no `permissions:` field — subagent constraints are pure tool
allowlists, separate from the profile permission rulesets described in
[Permissions](permissions.md).

## The 14-role roster

`general`, `orchestrator`, `planner`, `execution`, `deep-frontend`,
`deep-backend`, `reviewer`, `quick`, `bulk`, `codebase-search`,
`repo-analyst`, `docs-research`, `debug-oracle`, `git-glue` — each with
least-privilege tools and a focused role prompt. Each role also resolves to a
model through a degradation-aware fallback chain; see
[Subagent Routing](../reference/subagent-routing.md) for the full chains and
the rules that govern them.

### Reviewer contract

Enforced in code, not just convention:

- **Cross-vendor, always.** A def's own configured cross-vendor chain wins
  first; the built-in pick (a reviewer from a different vendor than the live
  session's model) is the final fallback.
- **Never same-vendor** — errors instead of collapsing to the same provider.
  **Never `max` effort** — clamped to `high`.
- Output template: one `Review: <what was reviewed>` line, then
  `<file>:<line> — <severity> — <problem> → <fix>` per finding (most severe
  first, or "no findings"), then `VERDICT: approve | needs-work`.

For the `/agents` picker, background spawning, and `/ultracode`, see
[Using Subagents](../usage/using-subagents.md).
