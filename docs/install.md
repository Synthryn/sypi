# Install & update

jardopi is a standard **Pi package** -- one repo bundling 66 extensions plus the `maple`
statusline theme, declared under the `pi` key in [`package.json`](../package.json). Pi
handles install, `npm install`, updates, and loading. There is no standalone jardopi
binary; every command runs inside Pi.

## Prerequisite

```bash
npm i -g @earendil-works/pi-coding-agent   # or Pi's install script from https://pi.dev
```

## Install

```bash
pi install git:github.com/jardo5/jardopi
```

Pi clones to `~/.pi/agent/git/github.com/jardo5/jardopi`, runs `npm install --omit=dev`
there (so the few extensions with runtime deps -- `jardopi-memory`, `jardopi-web`,
`jardopi-anthropic-billing` -- work), records the package in `~/.pi/agent/settings.json`,
and loads every extension. Host libraries (`@earendil-works/*`, `typebox`) are
`peerDependencies` aliased to your Pi install, never bundled.

This repo is **private**, so the clone authenticates through your system git -- the same
SSH keys or `gh`/credential-helper you already use:

```bash
pi install git:git@github.com:jardo5/jardopi
pi install ssh://git@github.com/jardo5/jardopi
```

## First run

Nothing is seeded at install time; it happens on the first session, idempotently, and
never overwrites a file you have edited:

- `jardopi-profile` writes the `personal`/`work` profiles + `state.json`.
- `jardopi-permissions` writes the `personal`/`work` permission rulesets.
- `jardopi-statusline` installs the `maple` theme.

## Update

```bash
pi update --extensions        # reconcile installed packages to their configured git refs
pi update --all               # the above, plus update Pi itself
pi install git:github.com/jardo5/jardopi@<ref>   # move to a specific tag/commit
```

Re-running `pi install` also reconciles the clone.

## Config

Each profile is one `profile.json` under `~/.pi/agent/jardopi/profiles/`
(`personal.json`, `work.json`, ...); see [`CONFIG.md`](../CONFIG.md) for the keys, and the
generated [`profile.schema.json`](../profile.schema.json) for editor autocomplete and
validation. Secrets never live in the profile -- provider tokens sit in the OS keyring or
Pi's `auth.json`.

`pi install` ships only code, not your user config. `~/.pi/agent/settings.json`
(model/provider prefs, keybindings, the `packages` entry) and any hand-tuned profile edits
are [chezmoi](https://chezmoi.io)'s job, managed in your dotfiles repo. That keeps
machine-specific config out of this repo while `pi install` keeps the extensions identical
everywhere.

## Storage model

Pi owns `~/.pi/agent/` (`PI_CODING_AGENT_DIR`). jardopi lives inside it -- there is no
`~/.jardopi/`.

```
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
(`<basename>-<8 hex of sha256(abs path)>`). jardopi never writes into a user's project --
the only in-repo path it ever _reads_ is an explicit `.pi/jardopi/` override (e.g. a
project-level skill).

## Health

Run `/doctor` -- a read-only health check that surfaces the failures which otherwise stay
silent on a given machine: provider auth and OAuth expiry, background-LLM reachability, the
rtk proxy's missing-binary degradation, MCP server reachability, profile/state parse
health, active-profile config validation (bad values, unknown keys, dangling references),
the verification gate, and scratch growth. It never mutates, never makes an LLM call, and
costs zero standing tokens. Extensions also self-report problems live through the session
UI (`ctx.ui.notify`).
