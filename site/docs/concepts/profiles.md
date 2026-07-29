# Profiles

A profile is sypi's home base: **the active profile determines everything
else** — which extensions, skills, and MCP servers load, plus the model,
effort, prompt, permission ruleset, subagent preset, theme, and every
behavior gate. Each profile is a single JSON file under
`~/.pi/agent/sypi/profiles/`, and its filename is its name (`personal.json`
→ profile `personal`). Every extension reads the active profile directly
through `core/profile.ts` — there's no god-extension pushing state around.

## Four profiles ship

Seeded on first run (see
[Installation](../getting-started/installation.md#first-run)). Two say where
you are working; two say what class of model you are working with. Each states
its purpose in its own `description`, which is the line the picker shows.

- **`personal`** — the default, for your own machine and your own repos. Loose
  permissions, memory captures as you go, context and usage meters on.
- **`work`** — for someone else's codebase. Strict permissions (see
  [Permissions](permissions.md)), memory capture off entirely, project trust
  never automatic, the sandbox observing, a tighter blast radius (3 files / 80
  lines), diagnostics after every edit, and `atlassian.readOnly` gating.
- **`frontier`** — for a top-tier model. High effort, a long leash (12 files /
  600 lines), late compaction with big tool results, memory consolidation on,
  and the drift nudge off — it plans well enough not to be interrupted.
- **`economy`** — for a small or cheap model. Low effort, early compaction with
  small tool results, a 2-file scope, longer plans, the post-hoc prose
  compressor on, and no feature that costs an extra model call.

None of them is a copy of another with one field changed, and none is a
ceiling: every field any of them sets is editable in `/profile`, and a profile
you make yourself starts from pure defaults.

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
- **A bad profile names the field.** At session start sypi reports what is
  wrong with the profile it just read, one line per problem: the exact dotted
  path, the reason it was rejected, and what to do about it — `"bashTimeout.defaultMs"
must be number - correct the value`. A key it does not recognize is a
  warning, not a failure: the profile still loads and the key is carried
  through, so a profile written for a newer build still works here.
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
