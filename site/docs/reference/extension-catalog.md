# Extension catalog

Every extension SyPi knows by name, what it does, what it adds to a session, and whether it ships in the box.

The catalog holds 54 entries. Twenty-eight are core and run without any install. Twenty-six are optional and do nothing until you install them, and one of those twenty-six — `mysql` — is refused by this build.

Open the same list inside a session with `/extensions`.

## Core extensions

These 28 packages ship inside the product. They need no install, and `/extensions` cannot remove them.

| Name          | What it does                                                             | Adds                                     |
| ------------- | ------------------------------------------------------------------------ | ---------------------------------------- |
| `ask`         | interactive 1–4 question prompt with validated options                   | tool `ask_user`                          |
| `budget`      | preflight token budgeting and prefix-cache accounting                    | `/budget`                                |
| `checkpoint`  | working-tree checkpoints and read-only branch review                     | `/undo`, tool `checkpoint`               |
| `compaction`  | model-requested compaction of the session at a natural task boundary     | tool `compact`                           |
| `context`     | context composition, spend, routing, and cache-savings reports           | `/tokens`, tool `context_report`         |
| `doctor`      | read-only health aggregator surfacing silent failure classes             | `/doctor`                                |
| `editor`      | boxed prompt input that subclasses the host custom editor                | —                                        |
| `ext`         | install and remove optional extensions through the catalog               | `/extensions`                            |
| `goal`        | one active persistent goal with bounded continuation backstops           | `/goal`, tool `goal`                     |
| `hashline`    | content-hash anchored edits with host-owned project trust                | tool `edit`                              |
| `loopguard`   | block repeated non-read tool calls and configured session API-spend caps | —                                        |
| `mcp`         | one generic MCP client surfacing every server through one tool           | `/mcp`, tool `mcp`                       |
| `notify`      | local desktop notifications after long interactive turns                 | —                                        |
| `osc`         | terminal hyperlinks, shell marks, and taskbar progress when enabled      | —                                        |
| `permissions` | approval policy source driving the tool-call authority                   | —                                        |
| `plan`        | reviewed plans that seed the task board                                  | `/plan`, `/tasks`, tools `plan`, `tasks` |
| `redact`      | mask secret values before model-visible tool results                     | —                                        |
| `report`      | on-the-fly bug reports with session context captured                     | `/report`                                |
| `rtk`         | forced rtk token-killer proxy over every bash command                    | —                                        |
| `sandbox`     | filesystem-sandbox hook half: wraps bash in seatbelt                     | —                                        |
| `scratch`     | a per-session throwaway workspace outside any repo                       | tool `scratch`                           |
| `sessions`    | automatic session naming after the first turn                            | —                                        |
| `skills`      | pins host skills machinery to the two sypi roots                         | `/skills`                                |
| `slashguard`  | prevent unknown leading slash-command typos from reaching a model        | —                                        |
| `stdin`       | deliver bounded piped input as the first interactive user turn           | —                                        |
| `subagents`   | background child sessions through one agent tool                         | `/agents`, tool `agent`                  |
| `theme`       | shipped theme library, install location, and picker                      | `/theme`                                 |
| `web`         | key-free web fetch and ranked search as one tool                         | tool `web`                               |

Two of these are staged with the product but stay out of the default set: `editor` and `budget`. The board still marks them core, so `/budget` and the boxed prompt input are not available in a default session.

Two need a program outside SyPi. `checkpoint` needs `git` on your `PATH`. `notify` needs `terminal-notifier` or `osascript` on macOS, `notify-send` on Linux, and PowerShell on Windows.

## Optional extensions

Install these before they run. Context cost is the tokens an entry's tools add to every request, as the catalog lists them.

| Name               | What it does                                                             | Adds                           | Needs                                                                               | Context cost |
| ------------------ | ------------------------------------------------------------------------ | ------------------------------ | ----------------------------------------------------------------------------------- | ------------ |
| `ast-edit`         | structural search and project-authorized rewrites with ast-grep          | `/ast-edit`, tool `ast_edit`   | pinned ast-grep binary, or ast-grep on `PATH`                                       | ~180         |
| `atlassian`        | host-owned Jira and Confluence access through Atlassian OAuth            | `/atlassian`, tool `atlassian` | Atlassian account                                                                   | 0            |
| `code-intel`       | lsp intelligence as one tool — rename, diagnostics, defs, refs, hover    | tool `code_intel`              | `typescript-language-server` for TS and JS; a configured server for other languages | ~544         |
| `codegraph`        | local TypeScript and JavaScript structural code graph                    | tool `codegraph`               | —                                                                                   | ~305         |
| `digest`           | session-start recap of commits since this machine last visited a project | —                              | `git` on `PATH`                                                                     | 0            |
| `drift`            | ask-before-assume classifier and deterministic detour nudges             | —                              | —                                                                                   | 0            |
| `ember`            | optional Ember terminal theme pack                                       | —                              | —                                                                                   | 0            |
| `google-oauth`     | Google subscription providers through host-owned OAuth                   | —                              | Google account with subscription access                                             | 0            |
| `kimi-oauth`       | Kimi subscription provider through host-owned device OAuth               | —                              | Kimi account with subscription access                                               | 0            |
| `memory`           | local vector memory with semantic search and auto-capture                | `/memory`, tool `memory`       | —                                                                                   | —            |
| `minimax-provider` | host-owned MiniMax provider login, status, and removal controls          | `/minimax`                     | MiniMax account                                                                     | 0            |
| `netpeek`          | browser network capture with credential redaction                        | tool `netpeek`                 | —                                                                                   | ~363         |
| `openrouter`       | per-model upstream routing controls for OpenRouter                       | `/provider`                    | OpenRouter account                                                                  | 0            |
| `playbook`         | deterministic task guidance injected once on matching tool input         | —                              | —                                                                                   | 0            |
| `plumber`          | bounded JSON and CSV SQL queries                                         | tool `plumber`                 | —                                                                                   | ~502         |
| `scheduler`        | persistent cron, interval, and one-time prompts                          | `/schedule`, tool `schedule`   | —                                                                                   | ~373         |
| `scope`            | guard unread edits, oversized batches, and declared change scope         | —                              | —                                                                                   | 0            |
| `slop`             | scan a repo or diff for ai-slop tells against editable rules             | `/slop`, tool `slop`           | `git` on `PATH`                                                                     | ~246         |
| `survey`           | deterministic repository maps injected once at session start             | —                              | `git` on `PATH`                                                                     | 0            |
| `swagger`          | bounded OpenAPI document loading and compact endpoint queries            | tool `swagger`                 | —                                                                                   | ~249         |
| `tasks`            | local markdown task boards and task tooling                              | `/tasks`, tool `tasks`         | —                                                                                   | ~234         |
| `telemetry`        | durable local metrics about sessions, tools and spend                    | —                              | Node.js 22.5.0 or later for SQLite recording                                        | 0            |
| `tracker`          | GitHub issue tracker behind one profile-scoped tool                      | tool `tracker`                 | GitHub CLI (`gh`) on `PATH`, signed in with `gh auth login`                         | ~233         |
| `verify`           | verification receipts and trusted configured gates                       | —                              | —                                                                                   | 0            |
| `view`             | render project markdown as a display-only transcript entry               | `/md`, tool `md`               | —                                                                                   | ~73          |

Every entry also needs `npm`, which the installer uses to fetch a remote source.

The `tasks` entry ships inside the core `sypi-plan` package. The task board is already in a default session. Installing `tasks` fetches the same package a second time.

## What is not in the catalog

`mysql` still has an entry in the catalog file and a package in the source tree, but this build filters it out of the installable list. Installing it is refused: `ext mysql is not shipped in this build`.

## Where the catalog comes from

The catalog is one JSON document, format version 2. Copies load later-wins, and the last valid layer answers:

1. the seed bundled with the product, at `packages/coding-agent/src/core/catalog/index.json`
2. `~/.sypi/ext/index.json`, seeded from the bundled copy on first run
3. `<cwd>/.sypi/ext/index.json`, read only when you trust the project

Seeding writes only when the target is absent, so your edits to `~/.sypi/ext/index.json` survive a restart. SyPi does not refresh the catalog over the network.

Each entry records a short name, a one-line summary, the extension API range the package was built against, a pinned source with integrity, its declared requirements, and its listed context cost. An official entry pins an npm spec with a sha512 tarball hash, or a git spec with a ref and a full commit sha.

## Where an extension's code lives

| Kind                        | Path                                                                |
| --------------------------- | ------------------------------------------------------------------- |
| core, in a source checkout  | `packages/coding-agent/dist/bundled-extensions/<package>/`          |
| core, in a compiled binary  | `~/.sypi/bundled-extensions/<package>/`, written out on first start |
| optional, from npm          | `~/.sypi/npm/node_modules/<package>/`                               |
| optional, from git          | `~/.sypi/git/<host>/<path>/`                                        |
| optional, from a local path | wherever you pointed it                                             |

A project-scoped install (`sypi resource install -l`) uses `<cwd>/.sypi/npm/` and `<cwd>/.sypi/git/` instead.

Set `SYPI_BUNDLED_EXTENSIONS_DIR` to read the core set from somewhere else.

## Extension API version

This build is extension API `0.3`. Every shipped package declares the range `>=0.3 <0.4`. A package outside the running build's range is refused before its module loads.

## Next

- [Install an extension](../extend/install-an-extension.md) — the board, the source forms, and what an install records.
- [A command or extension is missing](../fix/an-extension-or-command-is-missing.md) — why an installed extension does not run.
- [Slash commands](slash-commands.md) — every command you can type, and which extension owns it.
