# Profiles

A profile is the "home base" (`jardopi-profile`, T-085): **which profile is active
determines everything else** — extensions, skills, MCP servers, subagent preset, model,
effort, permission ruleset, theme. Profiles are maximal, one JSON file each under
`~/.pi/agent/jardopi/profiles/`. Every other extension self-reads the active profile
through `core/profile.ts` — there's no god-extension pushing state around.

Two profiles ship, seeded on first run:

- **`personal`** — the default. Loose permissions, subs before OpenRouter money.
- **`work`** — strict permissions (see [`permissions.md`](./permissions.md)), a
  different subagent routing preset, and `atlassian.readOnly` gating.

## `/profile`

Bare `/profile` opens a picker anchored in place of the editor (the same mechanism as
native `/model`, not a floating overlay). Selecting a profile opens an **editor** whose
rows drill into sub-pickers:

- **use** — switch to this profile
- **extensions -** `N on/M off` — toggle which extensions load
- **skills -** — per-profile skill enable/disable
- **mcp -** — which MCP servers this profile connects
- **subagent preset -** — the routing preset `jardopi-subagents` uses
- **model -**
- **effort -**
- **permissions -** — which ruleset this profile maps to
- **theme -**

Every write persists straight to the profile JSON. `/profile <name>` is a fast-path
switch (with argument completions).

## What happens on switch

Pi decides which extensions load only at (re)load time, from `settings.json` filter
patterns — there's no runtime enable/disable API. So every switch (and every dirty edit
of the active profile) syncs the profile's extension gate into the package's
`settings.json` entry and then does a clean `ctx.reload()`. The reload's
`session_shutdown`/`session_start` also re-runs `jardopi-mcp`'s per-profile connect and
`jardopi-skills`' path discovery, while theme/effort/preset/permissions hot-apply by
re-reading the active profile. `jardopi-profile` itself is never gated (self-lockout
guard). On `session_start` the gate is re-synced (covers profiles hand-edited between
sessions), with a `/reload` hint if it drifted.

A switch persists across restart and re-applies every domain (reloading where hot-apply
isn't possible).
