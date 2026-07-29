# Installation

sypi is one repo — the vendored coding-agent core plus 68 extensions and
the `maple` statusline theme, declared under the `pi` key in
`package.json`. There is no separate host to install first; building the
repo builds the CLI.

## Install

```bash
git clone git:github.com/jardo5/sypi
cd sypi
npm install
npm run build:packages
```

`npm install` pulls every workspace package's dependencies (so the few
extensions with runtime dependencies — `sypi-memory`, `sypi-web`,
`sypi-anthropic-billing` — work) and arms the commit hooks. `npm run
build:packages` builds the vendored core packages (`@synthryn/sypi-*`,
resolved against this repo's own workspace, never a separate install) and
produces the CLI.

## The command

The CLI is `sypi`. Every binary this repo publishes carries that name —
`sypi`, plus `sypi-ai` and `sypi-server` from the two secondary packages —
so nothing here claims a name another project already answers to, and
installing this set alongside the tool it was forked from collides with
nothing. Both can sit on one `PATH`; they are different commands.

## Release binaries

```bash
npm run build:binaries               # all five targets
npm run build:binaries linux-arm64   # or a subset
```

Each target lands in `packages/coding-agent/dist/` as
`sypi-<platform>-<arch>` — `darwin-arm64`, `darwin-x64`, `linux-x64`,
`linux-arm64`, and `win32-x64.exe`. They are cross-compiled, so only the one
matching the machine that built them has been run there.

That build leaves `dist/` in release layout — the assets and the `package.json`
each binary reads its version from sit beside them. The repo's own suite reads
that `package.json` as the package root, so run
`npm --prefix packages/coding-agent run clean && npm run build:packages` before
the gate again.

## First run

Nothing is seeded at install time. Seeding happens on the first session,
idempotently, and never overwrites a file you've already edited:

- `sypi-profile` writes the `personal`/`work` profiles plus `state.json`.
- `sypi-permissions` writes the `personal`/`work` permission rulesets.
- `sypi-statusline` installs the `maple` theme.

See [Profiles](../concepts/profiles.md) for what those seeded files control.

## Config sync

Cloning and building ships only code, not your user config. `~/.pi/agent/settings.json`
(model/provider prefs, keybindings, the `packages` entry) and any hand-tuned
profile edits are [chezmoi](https://chezmoi.io)'s job, managed in your own
dotfiles repo. That keeps machine-specific config out of this repo while
every machine's build stays identical.
