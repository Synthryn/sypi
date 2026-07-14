# jardopi

My personal [Pi](https://pi.dev) coding-agent setup, built as independent Pi extensions — stone by stone.

**Principle:** I rebuild features _my way_. I never install or import someone else's extension; I reference their source for behavior and use Pi's own platform APIs. See [`PLAN.md`](./PLAN.md).

jardopi is a standard **Pi package** — one repo bundling 32 extensions plus the `maple` theme, declared in [`package.json`](./package.json) under the `pi` key. Pi handles install, dependency `npm install`, updates, and loading. There is no jardopi CLI.

## Install

Prerequisite — install Pi itself:

```bash
npm i -g @earendil-works/pi-coding-agent   # or Pi's install script from https://pi.dev
```

Then install jardopi with one command:

```bash
pi install git:github.com/jardo5/jardopi
```

Pi clones the repo to `~/.pi/agent/git/github.com/jardo5/jardopi`, runs `npm install --omit=dev` there (so `jardopi-memory`, `jardopi-web`, and `jardopi-anthropic-billing`'s runtime deps just work), records the package in `~/.pi/agent/settings.json`, and loads every extension. The host libraries (`@earendil-works/*`, `typebox`) are `peerDependencies` aliased to your Pi install — never bundled.

First-run seeding happens automatically on the first session (no install step): `jardopi-profile` writes the `personal`/`work` profiles + `state.json`, `jardopi-permissions` writes the `readonly`/`default`/`git` rulesets, and `jardopi-statusline` installs the `maple` theme. All are idempotent and never overwrite your edits.

### Private repo

This repo is private, so the `git:` clone authenticates through your **system git** — the same SSH keys or `gh`/credential-helper you already use. No token plumbing in Pi. If your GitHub access is over SSH, either form works:

```bash
pi install git:git@github.com:jardo5/jardopi
pi install ssh://git@github.com/jardo5/jardopi
```

For non-interactive machines (CI), `GIT_TERMINAL_PROMPT=0` and a `GIT_SSH_COMMAND` with `BatchMode=yes` make the clone fail fast instead of hanging on a prompt.

## Update

```bash
pi update --extensions        # reconcile installed packages to their configured git refs
pi update --all               # the above, plus update Pi itself
pi install git:github.com/jardo5/jardopi@<ref>   # move to a specific tag/commit
```

Re-running `pi install` also reconciles the clone.

## Config sync (chezmoi)

Pi installs the **code**; it does not deliver your **user config**. `~/.pi/agent/settings.json` (model/provider prefs, keybindings, the `packages` entry) and any hand-tuned profile edits are [chezmoi](https://chezmoi.io)'s job, managed in your dotfiles repo. That keeps machine-specific config out of this repo (L3) while `pi install` keeps the extensions identical everywhere.

## Health

There is no `jardopi doctor`. Extensions self-report problems through the session UI (`ctx.ui.notify`) — e.g. the statusline warns if the theme fails to apply, subagents flag a malformed agent def, and the statusline's provider rows show auth/usage at a glance.

## Migrating a machine off the old CLI

Earlier machines used a `jardopi` CLI that **copied** core + extensions into `~/.pi/agent`. That path is retired (T-081). After `pi install`, clean up the stale copies so nothing loads twice:

```bash
rm -rf ~/.pi/agent/extensions/jardopi-*        # old per-extension copies
rm -rf ~/.pi/agent/jardopi/core                # old copied core
rm -f  ~/.pi/agent/jardopi/installed.json      # old install manifest
rm -f  ~/.local/bin/jardopi ~/.local/bin/jpi   # old CLI shims (adjust if JARDOPI_BIN_DIR differed)
```

Then remove the old bookkeeping key from `~/.pi/agent/settings.json` (the `"jardopi": { "extensions": [...] }` entry the CLI wrote) — Pi's `packages` array now tracks the install. **Keep** the rest of `~/.pi/agent/jardopi/` (`profiles/`, `permissions/`, `state.json`, `memory/`, `checkpoints/`, …) — that is real state, and the extensions re-seed only what's missing.

## Layout

| Path                                                 | What                                                                                                      |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [`PLAN.md`](./PLAN.md)                               | The master build plan — design laws, storage model, `jardopi-core`, and every extension spec. Start here. |
| [`package.json`](./package.json)                     | The Pi package manifest (`pi.extensions` = the install list, `pi.themes` = `maple`).                      |
| [`docs/extensions-map.md`](./docs/extensions-map.md) | Per-extension tier + core-module map (the retired `extensions.json` metadata).                            |
| [`docs/decisions/`](./docs/decisions/)               | The decision trail that produced the plan.                                                                |
| `core/`, `extensions/`                               | The shared library and the 32 extensions.                                                                 |
| `src/tasks/`                                         | An ordna-format task engine (byte-compatible file backend). Retained; no longer wired to a CLI.           |

_Private. MIT._
