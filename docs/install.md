# Install & update

jardopi is a standard **Pi package** — one repo bundling 34 extensions plus the `maple`
theme, declared under the `pi` key in [`package.json`](../package.json). Pi handles
install, `npm install`, updates, and loading. There is no jardopi CLI.

## Prerequisite

```bash
npm i -g @earendil-works/pi-coding-agent   # or Pi's install script from https://pi.dev
```

## Install

```bash
pi install git:github.com/jardo5/jardopi
```

Pi clones the repo to `~/.pi/agent/git/github.com/jardo5/jardopi`, runs
`npm install --omit=dev` there (so `jardopi-memory`, `jardopi-web`, and
`jardopi-anthropic-billing`'s runtime deps just work), records the package in
`~/.pi/agent/settings.json`, and loads every extension. The host libraries
(`@earendil-works/*`, `typebox`) are `peerDependencies` aliased to your Pi install —
never bundled.

This repo is private, so the clone authenticates through your **system git** — the
same SSH keys or `gh`/credential-helper you already use:

```bash
pi install git:git@github.com:jardo5/jardopi
pi install ssh://git@github.com/jardo5/jardopi
```

## First run

No install step seeds anything — it happens automatically on the first session:

- `jardopi-profile` writes the `personal`/`work` profiles + `state.json`.
- `jardopi-permissions` writes the `personal`/`work` permission rulesets.
- `jardopi-statusline` installs the `maple` theme.

All of this is idempotent and never overwrites a file you've already edited.

## Update

```bash
pi update --extensions        # reconcile installed packages to their configured git refs
pi update --all               # the above, plus update Pi itself
pi install git:github.com/jardo5/jardopi@<ref>   # move to a specific tag/commit
```

Re-running `pi install` also reconciles the clone.

## Storage model

Pi owns `~/.pi/agent/` (`PI_CODING_AGENT_DIR`). jardopi lives inside it — there is no
`~/.jardopi/`.

```
~/.pi/agent/
  extensions/                     # Pi loads every extension from here
  settings.json                   # Pi's own config; pi install patches the packages entry
  auth.json                       # Pi's own OAuth store (native /login writes here)
  themes/                         # jardopi-statusline installs maple.json here
  agents/                         # user-level agent-def overrides (T-080 scope 2)
  jardopi/                        # ALL jardopi global state
    profiles/                     # personal.json, work.json, …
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
(`<basename>-<8 hex of sha256(abs path)>`). jardopi never writes into a user's project —
the only in-repo path it ever _reads_ is an explicit `.pi/jardopi/` override (e.g. a
project-level skill).

## Config sync (chezmoi)

Pi installs the **code**; it does not deliver your **user config**.
`~/.pi/agent/settings.json` (model/provider prefs, keybindings, the `packages` entry) and
any hand-tuned profile edits are [chezmoi](https://chezmoi.io)'s job, managed in your
dotfiles repo. That keeps machine-specific config out of this repo while `pi install`
keeps the extensions identical everywhere.

## Health

There is no `jardopi doctor`. Extensions self-report problems through the session UI
(`ctx.ui.notify`) — e.g. the statusline warns if the theme fails to apply, subagents
flag a malformed agent def, and the statusline's provider rows show auth/usage at a
glance.
