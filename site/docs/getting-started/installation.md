# Installation

jardopi is a standard **Pi package** — one repo bundling 69 extensions plus
the `maple` statusline theme, declared under the `pi` key in `package.json`.
Pi handles install, `npm install`, updates, and loading. There is no
standalone jardopi binary; every command runs inside Pi.

## Prerequisite

Install Pi first:

```bash
npm i -g @earendil-works/pi-coding-agent   # or Pi's install script from https://pi.dev
```

## Install

```bash
pi install git:github.com/jardo5/jardopi
```

Pi clones the repo to `~/.pi/agent/git/github.com/jardo5/jardopi`, runs
`npm install --omit=dev` there (so the few extensions with runtime
dependencies — `jardopi-memory`, `jardopi-web`, `jardopi-anthropic-billing` —
work), records the package in `~/.pi/agent/settings.json`, and loads every
extension. Host libraries (`@earendil-works/*`, `typebox`) are
`peerDependencies` aliased to your Pi install, never bundled.

## First run

Nothing is seeded at install time. Seeding happens on the first session,
idempotently, and never overwrites a file you've already edited:

- `jardopi-profile` writes the `personal`/`work` profiles plus `state.json`.
- `jardopi-permissions` writes the `personal`/`work` permission rulesets.
- `jardopi-statusline` installs the `maple` theme.

See [Profiles](../concepts/profiles.md) for what those seeded files control.

## Config sync

`pi install` ships only code, not your user config. `~/.pi/agent/settings.json`
(model/provider prefs, keybindings, the `packages` entry) and any hand-tuned
profile edits are [chezmoi](https://chezmoi.io)'s job, managed in your own
dotfiles repo. That keeps machine-specific config out of this repo while
`pi install` keeps the extensions identical everywhere.
