# Profiles

A profile is your home base: **the active profile determines everything else** --
which extensions, skills, and MCP servers load, plus the model, effort, prompt,
permission ruleset, subagent preset, theme, and every behavior gate. Each profile is
a single JSON file under `~/.pi/agent/jardopi/profiles/`, and its filename is its name.
Every extension self-reads the active profile through `core/profile.ts` -- there is no
god-extension pushing state around.

For the full list of keys a profile can set -- types, allowed values, and defaults --
see [`CONFIG.md`](../CONFIG.md). The seeded `$schema` pointer at the top of each profile
drives editor autocomplete. Secrets never live in a profile: API keys, OAuth tokens, DB
passwords, and the ntfy push token stay in the OS keyring / `auth.json`.

Two profiles ship, seeded on first run:

- **`personal`** -- the default. Loose permissions, subscriptions before paid OpenRouter.
- **`work`** -- strict permissions (see [`permissions.md`](./permissions.md)), a
  different subagent routing preset, and `atlassian.readOnly` gating.

## `/profile`

Bare `/profile` opens a picker anchored in place of the editor (the same mechanism as the
native `/model` picker, not a floating overlay). Selecting a profile opens an editor whose
rows drill into sub-pickers -- **use** (switch to it), plus extensions, skills, mcp,
subagent preset, model, effort, permissions, and theme. Every write persists straight to
the profile JSON. `/profile <name>` is a fast-path switch with argument completion.

## What happens on switch

Pi decides which extensions load only at (re)load time, from `settings.json` filter
patterns -- there is no runtime enable/disable API. So every switch (and every dirty edit
of the active profile) syncs the profile's extension gate into the package's
`settings.json` entry, then does a clean `ctx.reload()`. That reload also re-runs each
profile-scoped setup (per-profile MCP connect, skill path discovery), while theme, effort,
preset, and permissions hot-apply by re-reading the active profile. `jardopi-profile`
itself is never gated (self-lockout guard). On `session_start` the gate is re-synced --
covering profiles hand-edited between sessions -- with a `/reload` hint if it drifted.

A switch persists across restart and re-applies every domain, reloading where hot-apply
is not possible.
