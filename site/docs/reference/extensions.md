# Extensions

Extensions are optional packages that add capabilities to sypi. Required
product behavior is core and ships compiled into the product binary; an
extension is anything a person can choose to install. Install only sources you
trust and review declared external account, credential, and tool requirements
before allowing a write.

The active profile controls which installed optional capabilities are available.
Use the extension management surface to review installed packages and their
status. An optional extension that is not installed is never resolved, never
imported, and contributes no tool schema and no prompt fragment.

## Installing

`/extensions` is the extension manager (its legacy alias `/ext` keeps working).
Bare `/extensions` opens a board listing the catalog and your installed set;
the argument forms are the fast paths:

```
/extensions install <name>       # resolve a short name through the catalog
/extensions install <source>     # take a source spec verbatim
/extensions remove <name>        # remove by catalog name
/extensions list                 # review what is installed
```

A short name resolves through the product catalog. Anything else is a source
spec, passed through untouched:

- `npm:@scope/pkg@1.2.3` - an exact npm package
- `git:github.com/user/repo@v1` - a git repository at a ref
- `https://...` - a URL
- `./local/path` - a local directory

An install records one source in the `packages` list of product-owned state
under the sypi state root. It never edits the repository or the product
manifest, and it updates the active profile's gate so a newly installed
extension is enabled. The extension set is resolved at load time, so an
install or removal takes effect on the next load; `/extensions` reloads for
you.

## Core and optional

- **Core** - the bundled default set: extension packages staged into the
  product binary that run without any install. Two staged packages (`editor`
  and `budget`) are opt-in and stay out of the default set until installed by
  name.
- **Optional** - absent until you install its package. An official optional
  follows the same contract as any independently installed package.

The tables below list the product catalog. A `core` entry ships in the
bundled set and is already running - it needs no install. An `opt-in` entry
ships in the bundle but is disabled by default; installing it by name enables
it. Every other entry must be installed before it runs.

## The catalog

The catalog is a single JSON document (format v2) bundled with the product and
seeded into product state on first run. Copies load later-wins: the bundled
seed, the global state copy, and a trust-gated project override. A hosted
registry will refresh the global copy in the same format. The tables below
list every entry in the bundled seed; the Core column reflects the product's
bundled tier (the `tasks` entry is marked `core` because its package,
sypi-plan, ships in that tier). A state copy or project override may add
entries.

Each catalog entry records its short name, a one-line summary, the
extension-API range it was built against, an exact source with verified
integrity (an npm spec pinned with a sha512 tarball hash, or a git spec pinned
with a ref and full commit sha), and its declared external requirements. The
install flow verifies integrity and refuses an entry whose range excludes the
running build.

## By category

### Developer tools

| Extension     | Summary                                                               | Requirements                                                                                              | Core | Install                           |
| ------------- | --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ---- | --------------------------------- |
| `ast-edit`    | structural search and project-authorized rewrites with ast-grep       | npm; pinned ast-grep optional binary (explicit consent; PATH remains supported)                           |      | `/extensions install ast-edit`    |
| `code-intel`  | lsp intelligence as one tool - rename, diagnostics, defs, refs, hover | npm; typescript-language-server on PATH for TS/JS; configured language server on PATH for other languages |      | `/extensions install code-intel`  |
| `codegraph`   | local TypeScript and JavaScript structural code graph                 | npm                                                                                                       |      | `/extensions install codegraph`   |
| `doctor`      | read-only health aggregator surfacing silent failure classes          | npm                                                                                                       | core | `/extensions install doctor`      |
| `ext`         | install and remove optional extensions through the catalog            | npm                                                                                                       | core | `/extensions install ext`         |
| `hashline`    | content-hash anchored edits with host-owned project trust             | npm                                                                                                       | core | `/extensions install hashline`    |
| `permissions` | approval policy source driving the tool-call authority                | npm                                                                                                       | core | `/extensions install permissions` |
| `rtk`         | forced rtk token-killer proxy over every bash command                 | npm                                                                                                       | core | `/extensions install rtk`         |
| `sandbox`     | filesystem-sandbox hook half: wraps bash in seatbelt                  | npm                                                                                                       | core | `/extensions install sandbox`     |
| `scope`       | guard unread edits, oversized batches, and declared change scope      | npm                                                                                                       |      | `/extensions install scope`       |
| `slop`        | scan a repo or diff for ai-slop tells against editable rules          | npm; git on PATH                                                                                          |      | `/extensions install slop`        |
| `verify`      | verification receipts and trusted configured gates                    | npm                                                                                                       |      | `/extensions install verify`      |

### Workflow

| Extension    | Summary                                                                  | Requirements     | Core | Install                          |
| ------------ | ------------------------------------------------------------------------ | ---------------- | ---- | -------------------------------- |
| `checkpoint` | working-tree checkpoints and read-only branch review                     | npm; git on PATH | core | `/extensions install checkpoint` |
| `digest`     | session-start recap of commits since this machine last visited a project | npm; git on PATH |      | `/extensions install digest`     |
| `drift`      | ask-before-assume classifier and deterministic detour nudges             | npm              |      | `/extensions install drift`      |
| `goal`       | one active persistent goal with bounded continuation backstops           | npm              | core | `/extensions install goal`       |
| `plan`       | reviewed plans that seed the task board                                  | npm              | core | `/extensions install plan`       |
| `playbook`   | deterministic task guidance injected once on matching tool input         | npm              |      | `/extensions install playbook`   |
| `report`     | on-the-fly bug reports with session context captured                     | npm              | core | `/extensions install report`     |
| `skills`     | pins host skills machinery to the two sypi roots                         | npm              | core | `/extensions install skills`     |
| `subagents`  | background child sessions through one agent tool                         | npm              | core | `/extensions install subagents`  |
| `survey`     | deterministic repository maps injected once at session start             | npm; git on PATH |      | `/extensions install survey`     |
| `tasks`      | local markdown task boards and task tooling (ships with sypi-plan)       | npm              | core | `/extensions install tasks`      |

### Productivity

| Extension    | Summary                                                                  | Requirements                               | Core   | Install                          |
| ------------ | ------------------------------------------------------------------------ | ------------------------------------------ | ------ | -------------------------------- |
| `ask`        | interactive 1-4 question prompt with validated options                   | npm                                        | core   | `/extensions install ask`        |
| `budget`     | preflight token budgeting and prefix-cache accounting                    | npm                                        | opt-in | `/extensions install budget`     |
| `compaction` | model-requested conversation compaction at a natural task boundary       | npm                                        | core   | `/extensions install compaction` |
| `context`    | context composition, spend, routing, and cache-savings reports           | npm                                        | core   | `/extensions install context`    |
| `editor`     | boxed prompt input that subclasses the host custom editor                | npm                                        | opt-in | `/extensions install editor`     |
| `loopguard`  | block repeated non-read tool calls and configured session API-spend caps | npm                                        | core   | `/extensions install loopguard`  |
| `memory`     | local vector memory with semantic search and auto-capture                | npm                                        |        | `/extensions install memory`     |
| `osc`        | terminal hyperlinks, shell marks, and taskbar progress when enabled      | npm                                        | core   | `/extensions install osc`        |
| `redact`     | mask secret values before model-visible tool results                     | npm                                        | core   | `/extensions install redact`     |
| `scheduler`  | persistent cron, interval, and one-time prompts                          | npm                                        |        | `/extensions install scheduler`  |
| `scratch`    | a per-session throwaway workspace outside any repo                       | npm                                        | core   | `/extensions install scratch`    |
| `sessions`   | automatic session naming after the first turn                            | npm                                        | core   | `/extensions install sessions`   |
| `slashguard` | prevent unknown leading slash-command typos from reaching a model        | npm                                        | core   | `/extensions install slashguard` |
| `stdin`      | deliver bounded piped input as the first interactive user turn           | npm                                        | core   | `/extensions install stdin`      |
| `telemetry`  | durable local metrics about sessions, tools and spend                    | npm; Node.js >=22.5.0 for SQLite recording |        | `/extensions install telemetry`  |
| `view`       | render project markdown as a display-only transcript entry               | npm                                        |        | `/extensions install view`       |

### Integrations

| Extension    | Summary                                                        | Requirements                                                                  | Core | Install                          |
| ------------ | -------------------------------------------------------------- | ----------------------------------------------------------------------------- | ---- | -------------------------------- |
| `atlassian`  | host-owned Jira and Confluence access through Atlassian OAuth  | npm; Atlassian account                                                        |      | `/extensions install atlassian`  |
| `mcp`        | one generic MCP client surfacing every server through one tool | npm                                                                           | core | `/extensions install mcp`        |
| `netpeek`    | browser network capture with credential redaction              | npm                                                                           |      | `/extensions install netpeek`    |
| `openrouter` | per-model upstream routing controls for OpenRouter             | npm; OpenRouter account for authenticated routing                             |      | `/extensions install openrouter` |
| `tracker`    | GitHub issue tracker behind one profile-scoped tool            | npm; GitHub CLI (gh) on PATH; GitHub account authenticated with gh auth login |      | `/extensions install tracker`    |

### Auth

| Extension          | Summary                                                         | Requirements                                | Core | Install                                |
| ------------------ | --------------------------------------------------------------- | ------------------------------------------- | ---- | -------------------------------------- |
| `google-oauth`     | Google subscription providers through host-owned OAuth          | npm; Google account for subscription access |      | `/extensions install google-oauth`     |
| `kimi-oauth`       | Kimi subscription provider through host-owned device OAuth      | npm; Kimi account with subscription access  |      | `/extensions install kimi-oauth`       |
| `minimax-provider` | host-owned MiniMax provider login, status, and removal controls | npm; MiniMax account                        |      | `/extensions install minimax-provider` |

### Data query

| Extension | Summary                                                       | Requirements | Core | Install                       |
| --------- | ------------------------------------------------------------- | ------------ | ---- | ----------------------------- |
| `mysql`   | gated read-only SQL access to MySQL and Postgres              | npm          |      | `/extensions install mysql`   |
| `plumber` | bounded JSON and CSV SQL queries                              | npm          |      | `/extensions install plumber` |
| `swagger` | bounded OpenAPI document loading and compact endpoint queries | npm          |      | `/extensions install swagger` |
| `web`     | key-free web fetch and ranked search as one tool              | npm          | core | `/extensions install web`     |

### Notifications

| Extension | Summary                                                  | Requirements                                                                              | Core | Install                      |
| --------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ---- | ---------------------------- |
| `notify`  | local desktop notifications after long interactive turns | npm; terminal-notifier or osascript on macOS; notify-send on Linux; PowerShell on Windows | core | `/extensions install notify` |

### Theme

| Extension | Summary                                             | Requirements | Core | Install                     |
| --------- | --------------------------------------------------- | ------------ | ---- | --------------------------- |
| `ember`   | optional Ember terminal theme pack                  | npm          |      | `/extensions install ember` |
| `theme`   | shipped theme library, install location, and picker | npm          | core | `/extensions install theme` |

## See also

- [Authoring extensions](authoring-extensions.md) - the package contract and
  the extension API.
- [Security](security.md) - extensions and project trust.
