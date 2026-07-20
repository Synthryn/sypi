# jardopi

My personal [Pi](https://pi.dev) coding-agent setup — a collection of
independent Pi extensions built on Pi's own platform APIs. I rebuild the
features I want _my way_ rather than installing someone else's extension. See
[`CLAUDE.md`](./CLAUDE.md) for the design laws.

jardopi is a standard **Pi package**: one repo bundling **66 extensions**,
declared under the `pi.extensions` key in [`package.json`](./package.json). Pi
handles install, `npm install`, updates, and loading — there is no jardopi CLI.

## Install

Install Pi first:

```bash
npm i -g @earendil-works/pi-coding-agent   # or the install script at https://pi.dev
```

Then install jardopi:

```bash
pi install git:github.com/jardo5/jardopi
```

Pi clones the repo to `~/.pi/agent/git/github.com/jardo5/jardopi`, runs
`npm install --omit=dev` there (so the runtime deps for `jardopi-memory`,
`jardopi-web`, and `jardopi-anthropic-billing` just work), records the package in
`~/.pi/agent/settings.json`, and loads every extension. Host libraries
(`@earendil-works/*`, `typebox`) are `peerDependencies` aliased to your Pi
install — never bundled.

On the first session, extensions self-seed — idempotent, never overwriting your
edits: the `personal`/`work` profiles plus `state.json`, the
`readonly`/`default`/`git` permission rulesets, and the `maple` statusline theme.

### Private repo

This repo is private, so the `git:` clone authenticates through your **system
git** — the same SSH keys or `gh`/credential-helper you already use. No token
plumbing in Pi. Over SSH, either form works:

```bash
pi install git:git@github.com:jardo5/jardopi
pi install ssh://git@github.com/jardo5/jardopi
```

For non-interactive machines (CI), set `GIT_TERMINAL_PROMPT=0` and a
`GIT_SSH_COMMAND` with `BatchMode=yes` so the clone fails fast instead of hanging
on a prompt.

## Update

```bash
pi update --extensions                            # reconcile installed packages to their configured git refs
pi update --all                                   # the above, plus update Pi itself
pi install git:github.com/jardo5/jardopi@<ref>    # move to a specific tag or commit
```

Re-running `pi install` also reconciles the clone.

## Config

All settings live in **one JSON file per profile** at
`~/.pi/agent/jardopi/profiles/<name>.json` — model, prompt, permissions ruleset,
which extensions and skills load, MCP servers, budgets, and behavior guards. The
active profile is tracked in `state.json`; a project can pin its own via
`.pi/jardopi/profile`.

- Every option — key, allowed values, and default — is documented in
  [`CONFIG.md`](./docs/CONFIG.md).
- The seeded `$schema` pointer at the top of each profile drives editor
  autocomplete and type hints from the generated `profile.schema.json`.
- **Secrets never live in a profile.** API keys, OAuth tokens, database
  passwords, and the ntfy push token live in the OS keyring / `auth.json`.

Reads are defensive: an unset key takes its default, and a present-but-mistyped
value falls back to the default with a one-time warning — one bad key never
invalidates the rest.

## Health — `/doctor`

`/doctor` is a read-only health aggregator. One command surfaces the failure
classes that otherwise fail silent: provider auth and OAuth expiry, background-LLM
reachability, the rtk proxy's missing-binary degradation, MCP server
reachability, profile/state parse health, active-profile config validation (bad
values, dangling references, unknown keys), the discovered verification gate, and
scratch-directory growth. Every probe is deterministic, bounded, and strictly
read-only — it never mutates and never issues an LLM call, so it costs zero
standing tokens and runs only when invoked.

Extensions also self-report problems live through the session UI
(`ctx.ui.notify`) — e.g. the statusline warns if the theme fails to apply.

## Config sync (chezmoi)

Pi installs the **code**; it does not deliver your **user config**.
`~/.pi/agent/settings.json` (model/provider prefs, keybindings, the `packages`
entry) and any hand-tuned profile edits are [chezmoi](https://chezmoi.io)'s job,
managed in your dotfiles repo. That keeps machine-specific config out of this
repo while `pi install` keeps the extensions identical everywhere.

## Docs

| Path                                   | What                                                          |
| -------------------------------------- | ------------------------------------------------------------- |
| [`CLAUDE.md`](./CLAUDE.md)             | Design laws, storage model, and repo conventions. Start here. |
| [`CONFIG.md`](./docs/CONFIG.md)        | Every profile option — allowed values and defaults.           |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) | The gate, extension architecture, and how to add one.         |
| [`EXTENSIONS.md`](./EXTENSIONS.md)     | Per-extension reference.                                      |
| [`docs/`](./docs/README.md)            | Usage guides — profiles, permissions, agents, and more.       |

`extensions/jardopi-tasks/` is a task engine exposed as the `tasks` tool and
`/tasks`.

## Contributing

Changes land through the gate: `npm run check` (typecheck, lint, format, test)
must be green before anything ships. Each extension imports only the core, owns
one domain, registers at most one model-facing tool, and writes zero state into
the repo. Full rules in [`CONTRIBUTING.md`](./CONTRIBUTING.md) and
[`CLAUDE.md`](./CLAUDE.md).

## License

Licensed under the GNU General Public License v2 — see [`LICENSE`](./LICENSE).
