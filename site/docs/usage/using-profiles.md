# Using Profiles

For what a profile actually is, see [Profiles](../concepts/profiles.md).

## `/profile`

Bare `/profile` opens a picker anchored in place of the editor (the same
mechanism as the native `/model` picker, not a floating overlay). Selecting a
profile opens an editor whose rows drill into sub-pickers — **use** (switch to
it), plus extensions, skills, mcp, subagent preset, model, effort,
permissions, and theme. Every write persists straight to the profile JSON.
`/profile <name>` is a fast-path switch with argument completion.

## What happens on switch

Pi decides which extensions load only at (re)load time, from `settings.json`
filter patterns — there's no runtime enable/disable API. So every switch (and
every dirty edit of the active profile) syncs the profile's extension gate
into the package's `settings.json` entry, then does a clean `ctx.reload()`.
That reload also re-runs each profile-scoped setup (per-profile MCP connect,
skill path discovery), while theme, effort, preset, and permissions hot-apply
by re-reading the active profile. `jardopi-profile` itself is never gated
(self-lockout guard). On session start the gate is re-synced — covering
profiles hand-edited between sessions — with a `/reload` hint if it drifted.

A switch persists across restart and re-applies every domain, reloading where
hot-apply isn't possible.
