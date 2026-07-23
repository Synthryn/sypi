# Profiles

A profile is jardopi's home base: **the active profile determines everything
else** — which extensions, skills, and MCP servers load, plus the model,
effort, prompt, permission ruleset, subagent preset, theme, and every
behavior gate. Each profile is a single JSON file under
`~/.pi/agent/jardopi/profiles/`, and its filename is its name (`personal.json`
→ profile `personal`). Every extension reads the active profile directly
through `core/profile.ts` — there's no god-extension pushing state around.

## Two profiles ship

Seeded on first run (see [Installation](../getting-started/installation.md#first-run)):

- **`personal`** — the default. Loose permissions, subscriptions before paid
  OpenRouter.
- **`work`** — strict permissions (see [Permissions](permissions.md)), a
  different subagent routing preset, and `atlassian.readOnly` gating.

## How config works

- **One surface.** A profile's JSON file is the only place these settings
  live; there are no scattered flags. The active profile's name is tracked in
  `~/.pi/agent/jardopi/state.json`; a project may pin its own via
  `.pi/jardopi/profile`.
- **Defensive reads with a warning.** Each block is read one key at a time. An
  unset key silently takes its default. A present-but-mistyped value also
  falls back to the default, but warns you once that session — a typo never
  silently reverts and leaves you wondering why nothing changed. One bad
  subkey can never invalidate the rest of the profile.
- **Editor autocomplete.** The seeded `$schema` pointer at the top of each
  profile drives autocomplete and value-type hints in your editor. It's
  permissive: unknown keys are allowed and never rejected.
- **Secrets never live here.** API keys, OAuth tokens, database passwords, and
  the ntfy push token live in the OS keyring / `auth.json`. A profile only
  ever holds non-secret config (a client ID, a host name, a connection name).
- **State and content are referenced, not inlined.** Rulesets, subagent
  rosters, themes, and playbooks are files on disk; the profile points at them
  _by name_ (`permissions`, `subagentPreset`, `theme`) rather than embedding
  their contents.

For the full list of keys a profile can set — types, allowed values, and
defaults — see the [profile config reference](../reference/profile-config.md).
