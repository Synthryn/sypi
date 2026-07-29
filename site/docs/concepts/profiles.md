# Profiles

A profile is sypi's home base: **the active profile determines everything
else** — which extensions, skills, and MCP servers load, plus the model,
effort, prompt, permission ruleset, subagent preset, theme, and every
behavior gate. Each profile is a single JSON file under
`~/.pi/agent/sypi/profiles/`, and its filename is its name (`personal.json`
→ profile `personal`). Every extension reads the active profile directly
through `core/profile.ts` — there's no god-extension pushing state around.

## Two profiles ship

Seeded on first run (see [Installation](../getting-started/installation.md#first-run)):

- **`personal`** — the default. Loose permissions, subscriptions before paid
  OpenRouter.
- **`work`** — strict permissions (see [Permissions](permissions.md)), a
  different subagent routing preset, and `atlassian.readOnly` gating.

## How a setting resolves

Three layers, later wins:

1. **Bundled defaults.** Seeded into your profile file on first run, never
   clobbering an edit you made. Anything still unset falls to the built-in
   default listed in the [config reference](../reference/profile-config.md).
2. **Global state.** `~/.pi/agent/sypi/profiles/<name>.json` — the file
   `/profile` edits, and the one that normally decides everything.
3. **Project override.** A repo you work in may layer fields on top by
   creating `.pi/sypi/profile.json`. Only keys it names change; the rest of
   your profile stands. A block merges key by key, a list replaces outright,
   and a layer that fails validation is skipped rather than breaking the
   session. Settings read through this layer today: the prompt's
   [style rules](../reference/profile-config.md#style) and guidelines. Every
   other setting still resolves at layer 2 and joins the layer as its
   subsystem moves onto it.

Which profile is active resolves the same way: a project's `.pi/sypi/profile`
pin beats the last-used name in `~/.pi/agent/sypi/state.json`, which beats
`personal`. Nothing outside `.pi/sypi/` is ever read from your repo, and
nothing is ever written into it.

## How config works

- **One surface.** A profile's JSON file is the only place these settings
  live; there are no scattered flags.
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
