# Storage Model

Pi owns `~/.pi/agent/` (`PI_CODING_AGENT_DIR`). jardopi lives inside it —
there is no `~/.jardopi/`.

```text
~/.pi/agent/
  extensions/                     # Pi loads every extension from here
  settings.json                   # Pi's own config; pi install patches the packages entry
  auth.json                       # Pi's own OAuth store (native /login writes here)
  themes/                         # jardopi-statusline installs maple.json here
  agents/                         # user-level agent-def overrides
  jardopi/                        # ALL jardopi global state
    profiles/                     # personal.json, work.json, ...
    state.json                    # active profile, last-used, misc switches
    permissions/                  # personal.jsonl, work.jsonl (+ optional *.guard.json)
    effort.json                   # per-profile thinking-level defaults
    subagents.json                # per-agent model/effort overrides (roster edits)
    memory/                       # sqlite-vec store, per-project namespace + global bucket
    atlassian/                    # tokens.json, config.json
    openrouter.json               # per-model provider pins
    skills/                       # user-root SKILL.md files
    scratch/<session>/            # per-session throwaway dir
    checkpoints/<slug>/           # shadow-repo snapshots
```

`<slug>` is a stable slug of a project's absolute path
(`<basename>-<8 hex of sha256(abs path)>`). jardopi never writes into a user's
project — the only in-repo path it ever _reads_ is an explicit
`.pi/jardopi/` override (e.g. a project-level skill).

## Secrets

Secrets never live in a profile or any other plain config file. API keys,
OAuth tokens, database passwords, and the ntfy push token sit in the OS
keyring, or in a `0600` file written atomically (write-then-rename) when a
keyring isn't available.

## Config tiers

A tunable value lives at the tier matching how it varies:

- A **per-profile field** when it differs work-vs-personal — added to the
  Profile schema, not a new file.
- A **standalone global `jardopi/<domain>.json`** when it's user-tunable but
  not profile-scoped, registry-shaped, holds live selection state, or needs
  `0600`/keyring protection.
- A **hardcoded constant** only when the behavior is invariant.

## Seeding

Each extension self-seeds its own defaults on session start — there's no
separate installer step. Seeding is idempotent and write-if-absent: a file
you've hand-edited is never overwritten, and a retired default is migrated
rather than deleted. Bundled defaults resolve relative to the extension file;
runtime/token files (`tokens.json`, `memory.db`, venvs) are created lazily,
never seeded.
