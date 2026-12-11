# SyPi

SyPi is a terminal coding agent with a web-like interface: chat bubbles, rendered Markdown, diffs,
tool cards, a settings page, a command palette, side panes for lazygit and Neovim, and a status
line, all drawn by the SyTUI engine. It is a client (`apps/sypi`) for a headless runtime
(`packages/runtime`) that owns profiles, sessions, providers, tools, permissions and the SQLite
journal. The client attaches to the runtime, or starts it, and can be closed while work keeps
running.

Everything you see is a setting or a slot. Labels, glyphs, sizes, colours, thresholds, timings,
which status segments show, the bubble style and the keys are all configurable (see
[configuration](docs/configuration.md)), and every surface can be extended, replaced, moved or
hidden by a package (see [slots](docs/slots.md)).

SyPi is under development. This checkout is a private development build, not a public release;
the [capability inventory](docs/capability-support.md) separates what has source evidence from
what is still open. Managed permissions are not an OS sandbox.

## Install and start

Requirements: Node.js 22.23.2 or newer in the Node 22 line, pnpm, and a prepared SyTUI bundle
(the client depends on the single `sytui` package, pinned in the root `package.json`).

```sh
node scripts/setup.mjs --sytui-bundle /path/to/qualified-sytui-bundle
pnpm run build
pnpm run start
```

- `setup` verifies the bundle, copies the pinned archives into the ignored `.cache/`, and
  installs `node_modules` exactly as `pnpm-lock.yaml` says (on the pinned SyTUI, without
  packages an older install left behind). It builds nothing.
- `build` compiles the runtime and the client.
- `start` (`node scripts/start.mjs`, or `bin/sypi`) opens the client in the directory you ran it
  from. Startup never builds, installs or runs checks.

Client options (after `--` when started through pnpm):

| Option                                | Meaning                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------- |
| `--workspace <dir>`                   | The workspace (default: the directory you started from)                   |
| `--state-directory <dir>`             | Runtime state directory (default: `<home>/state`)                         |
| `--config-file <file.toml>`           | One file standing in for the whole global settings layer                  |
| `--theme <id>`                        | Theme for this launch                                                     |
| `--fixture <script>`                  | Run against a scripted fake runtime instead of a provider (demos, tests)  |
| `--fixture-approval auto` or `manual` | Whether the fixture answers its approval requests itself (default `auto`) |

State from the old `$XDG_STATE_HOME/sypi` (default `~/.local/state/sypi`) is moved by an explicit
one-time copy: `pnpm run start -- --migrate-state --dry-run` lists what would be copied,
`-- --migrate-state` copies and verifies each file by SHA-256. It never changes the old directory.

On the first run the client offers an onboarding flow (`/onboarding` runs it again) that creates
a profile and signs in to a provider.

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

A project adds `<workspace>/.sypi/*.toml` for settings that belong to the project. See
[configuration](docs/configuration.md) for how the layers combine and reload.

## A short tour

- Type a message and press Enter. Shift+Enter (and `composer.newlineKey`, default Alt+Enter)
  inserts a newline. Esc stops the running task; Shift+Esc stops it and continues the queue.
- `/` opens the command list, `@` mentions a file or folder, `$` mentions a skill, and a prompt
  that starts with `!` runs a shell command yourself. See [the composer](docs/composer.md).
- Ctrl+K opens the command palette over commands, sessions, settings,
  profiles and messages. Ctrl+, opens the settings page.
- `/model` picks the model, `/login` signs in to a provider, `/profile` switches profile,
  `/new` starts a session, `/sessions` opens the session library.
- Alt+G opens lazygit and Alt+V opens Neovim beside the conversation.
- The agent can stop and ask you a question (a card above the composer), start long commands in
  the background (the Jobs tray, `/jobs`) and delegate to subagents; `/fork` copies a session
  from any message and `/tree` shows its family. See [agents and work](docs/agent-work.md).
- `/plan` (with the plan package) holds edits until you approve a plan, `/stats` (with the stats package) charts tokens, cost,
  models and tools by day, and Profiles → **Find other tools** imports MCP servers, rules and skills
  other tools left on this machine ([importing settings](docs/import-settings.md#find-other-tools)).

## Documentation

Using the client:

- [Configuration](docs/configuration.md): home, layers, hot reload, the settings page, profiles
- [Themes](docs/themes.md): the seven built-in themes, custom themes, tokens, accessibility modes
- [Keyboard](docs/keyboard.md): default keys, rebinding, the keymap editor
- [Commands](docs/actions.md): every command and key, aliases, renames, hiding
- [The composer](docs/composer.md): `/`, `!`, `$`, `@`, paste chips, images, history
- [Small screens](docs/responsive.md): phone-width layout, the menu and panels buttons
- [Status line](docs/statusline.md): segments, order, truncation, templates
- [Slots](docs/slots.md): the surfaces and how packages change them
- [Providers](docs/providers.md): the catalogue, sign-in, subscriptions that pause and resume
- [Agents and work](docs/agent-work.md): long turns, questions from the agent, background jobs,
  subagents and fallback chains, goal, todos, queue, memory, forking a session
- [Terminal and environment](docs/environment.md): detection, notifications, panes, images over
  SSH, copy on select, long sessions
- [Extensions](docs/extensions.md): packages and the official catalog, plugin tokens, tool
  toggles, MCP, skills, search and fetch, the browser package
- [Security](docs/security.md): redaction, approvals, grants
- [Headless](docs/headless.md): `sypi --print` for scripts and CI, `--mode ndjson` over stdio
- [Command line](docs/cli.md): options, `--set` for one run, shell completions, the resume line

Runtime and package reference:

- [Permissions](docs/permissions.md), [capability and blocker inventory](docs/capability-support.md)
- [Plugin SDK](docs/plugin-sdk.md), [embedding SyPi](docs/embedding.md), [lifecycle](docs/plugin-lifecycle.md),
  [installation](docs/plugin-installation.md),
  [installation inspection](docs/plugin-installation-inspection.md),
  [release](docs/plugin-release.md)
- [Provider coverage](docs/provider-coverage.md),
  [private provider selection](docs/private-provider-selection.md)
- [Importing settings](docs/import-settings.md) and [history](docs/import-history.md)
- [OS enforcement probe](docs/os-enforcement-probe.md)
- Optional packages: [search and fetch](plugins/search-fetch/README.md),
  [browser](plugins/browser/README.md), [goal](plugins/goal/README.md),
  [memory](plugins/memory/README.md), [subagents](plugins/subagents/README.md),
  [export](plugins/export/README.md),
  [git](plugins/git/README.md), [reader formats](plugins/reader-formats/README.md),
  [ssh hosts](plugins/ssh-hosts/README.md),
  [advisor](plugins/advisor/README.md),
  [skills registry](plugins/skills-registry/README.md), [plan](plugins/plan/README.md),
  [code kernels](plugins/eval-kernel/README.md), [security scan](plugins/security-scan/README.md),
  [debugger](plugins/debugger/README.md), [stream rules](plugins/stream-rules/README.md),
  [code intelligence](plugins/code-intelligence/README.md)

For development see [SECURITY.md](SECURITY.md). The client's
tests run with `cd apps/sypi && pnpm exec vitest run`; timing budgets run with
`pnpm --filter sypi-app run test:perf`.
