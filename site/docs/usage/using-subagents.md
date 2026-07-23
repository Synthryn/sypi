# Using Subagents

For the agent-definition file format and the role roster, see
[Subagents & Roster](../concepts/subagents-and-roster.md).

## `/agents` — the picker

A single anchored picker (like native `/model`). Rows are the active
roster's agent defs; the subtitle shows each def's description plus resolved
model; the active agent is marked `*`. Footer: `enter use · b task · e edit ·
esc close`.

- **Enter — use ("become")**: the main session adopts the hovered agent as
  its persona, applying its resolved **model + effort** to the live session
  and appending its system prompt to every turn for the rest of the session.
  Applies to every agent, including the neutral `general` default (which
  injects nothing); `general` resets every session start. The statusline
  shows `(agents) <name>`.
- **b — background task**: prompts for a task and spawns the hovered agent as
  a background child (same resolve → cost-gate → spawn path as the `agent`
  tool's `op:spawn`).
- **e — edit**: opens the hovered agent's editor. Per-agent model + effort
  persist to the profile's `subagents` block; custom models and the active
  preset stay in the per-extension `~/.pi/agent/jardopi/subagents.json`
  store.

By default a spawned child runs in place in the repo; pass `worktree:true` on
`op:spawn` to isolate it in a dedicated `git worktree add --detach` for
parallel or risky edits you merge back. Running children show in a footer
pill (`(idle) N agents`, `(needs approval)`). Non-interactive contexts (no
TUI) print the active agent and the roster table instead of opening the
picker.

## `/ultracode`

A session-scoped orchestration toggle (default **off**, resets every
session). While on, a system-prompt directive steers the main model to
decompose substantive requests and fan them out through the `agent` tool —
parallel spawns for independent work, an implement-then-review chain for
hard/risky work — staying inline only for trivial turns. Thinking level is
bumped to `xhigh` while on and restored on toggle off.

- `/ultracode` — toggle
- `/ultracode on|off|status` — explicit
