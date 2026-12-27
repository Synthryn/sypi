# Development

SyPi is a client (`apps/sypi`) for a headless runtime (`packages/runtime`) that owns profiles,
sessions, providers, tools, permissions and the SQLite journal. The client attaches to the runtime,
or starts it, and can be closed while work keeps running. Every surface is a setting or a
[slot](slots.md).

## Build from source

Requirements: Node.js 22.22.3+, 24.15+ or 26 (with SQLite 3.51.3 or newer) and pnpm. SyTUI comes
from npm: the client depends on `@synthryn/sytui`, pinned to an exact version in the root
`package.json`.

```sh
node scripts/setup.mjs
pnpm run build
pnpm run start
```

- `setup` installs `node_modules` exactly as `pnpm-lock.yaml` says (without packages an older
  install left behind) and the plugins' typecheck dependencies. It builds nothing.
- `build` compiles the runtime and the client.
- `start` (`node scripts/start.mjs`) opens the client in the directory you ran it from. Startup
  never builds, installs or runs checks.

To try a local SyTUI build, run `pnpm run bundle:local <directory>` in a built SyTUI checkout
(the directory must not exist yet), then in SyPi:

```sh
node scripts/setup.mjs --sytui-bundle <directory>
```

It unpacks that build over the installed package. Run `node scripts/setup.mjs` without the option
to go back to the npm release. A `.cache/sytui` folder left in an older checkout is no longer used
and can be deleted.

## Client options

Pass them after `--` when started through pnpm.

| Option                                | Meaning                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `--workspace <dir>`                   | The workspace (default: the directory you started from)                   |
| `--state-directory <dir>`             | Runtime state directory (default: `<home>/state`)                         |
| `--config-file <file.toml>`           | One file standing in for the whole global settings layer                  |
| `--theme <id>`                        | Theme for this launch                                                     |
| `--fixture <script>`                  | Run against a scripted fake runtime instead of a provider (demos, tests)  |
| `--fixture-approval auto` or `manual` | Whether the fixture answers its approval requests itself (default `auto`) |

See [command line](cli.md) for the rest.

## The SyPi home

Everything lives in one private home, `~/.sypi` (override with an absolute `SYPI_HOME`):

| Path                               | Holds                                                        |
| ---------------------------------- | ------------------------------------------------------------ |
| `config/*.toml`                    | Global settings (`config.toml` by convention)                |
| `config/profiles/<profile>/*.toml` | Settings of one profile                                      |
| `themes/*.json`                    | Your themes (`theme.directory` moves it)                     |
| `prompts/*.md`                     | Your prompt templates (`prompts.directory` moves it)         |
| `profiles/`, `plugins/`            | Runtime profile and package data                             |
| `state/`                           | Journal, sessions, artifacts, credentials, socket and tokens |
| `logs/`                            | Runtime logs                                                 |

To back up sessions, copy `state/journal.sqlite` together with its `journal.sqlite-wal` file, or
quit every SyPi window first so that the runtime is stopped.

A project adds `<workspace>/.sypi/*.toml` for settings that belong to the project. See
[configuration](configuration.md) for how the layers combine and reload.

## State migration

State from the old `$XDG_STATE_HOME/sypi` (default `~/.local/state/sypi`) is moved by an explicit
one-time copy: `pnpm run start -- --migrate-state --dry-run` lists what would be copied,
`-- --migrate-state` copies and verifies each file by SHA-256. It never changes the old directory.

## Checks

Run `pnpm check:fast` while working and `pnpm test --files <path>` for focused tests. Client tests
run with `node_modules/.bin/vitest run -c apps/sypi/vitest.config.ts <path>`. Timing budgets
run with `pnpm --filter sypi-app run test:perf`; the key-press budgets time SyPi's own work, not
the terminal's drawing. Security reporting is in
[SECURITY.md](../SECURITY.md).

## README media

`pnpm run build && pnpm media` regenerates `docs/public/media/` from the tapes in
`docs/media-src/`, using the client's fixtures (no provider or API key). `pnpm media palette` records
one tape. It needs vhs, ffmpeg, git, and the JetBrainsMono Nerd Font.

## Reference

- [Keyboard](keyboard.md), [commands](actions.md), [the composer](composer.md),
  [configuration](configuration.md), [themes](themes.md), [status line](statusline.md),
  [small screens](responsive.md),
  [phone and tablet over SSH](phone.md), [terminal and environment](environment.md)
- [Providers](providers.md), [provider coverage](provider-coverage.md),
  [private provider selection](private-provider-selection.md)
- [Agents and work](agent-work.md), [extensions](extensions.md), [security](security.md),
  [threat model for another device](remote-access-threat-model.md),
  [permissions](permissions.md), [headless](headless.md)
- [Plugin SDK](plugin-sdk.md), [embedding](embedding.md), [lifecycle](plugin-lifecycle.md),
  [installation](plugin-installation.md),
  [installation inspection](plugin-installation-inspection.md), [release](plugin-release.md)
- [Importing settings](import-settings.md) and [history](import-history.md),
  [OS enforcement probe](os-enforcement-probe.md)
- Each optional package has a `README.md` under [`plugins/`](../plugins)
