# Extensions map

Per-extension reference for the sypi extension set. The authoritative install
list is the `pi.extensions` array in [`package.json`](../package.json); this file
maps each shipped extension to the shared-core modules it imports, its runtime npm
dependencies, and what it does.

Of the 74 extension directories, 58 are registered in the runtime manifest and
ship by default, 14 more are opt-in installs listed in the `sypi-ext` catalog,
and two are deliberately registered nowhere: diagnostics, whose client is inert
until an endpoint exists, and the edit domain, whose registration its own design
note defers to a later pass. Every extension imports only `sypi-core` - the single
shared library - and never another extension, so the only build dependency any of
them has is on core; there is no inter-extension order to track. Runtime npm deps
install with the rest of the monorepo. The vendored core packages (`@synthryn/sypi-*`,
plus `typebox`) come from `peerDependencies` resolved against this repo's own
workspace, never bundled per extension.

`Core modules` lists which files under [`core/`](../core) an extension imports
directly (there is no core barrel — each module is imported from its own file).
`Runtime deps` lists real npm dependencies; `-` means
the extension is dependency-free.

| Extension              | Core modules                                                                          | Runtime deps                                    | What it does                                                                                                                                                                              |
| ---------------------- | ------------------------------------------------------------------------------------- | ----------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| sypi-anthropic-billing | cc-seed, identity-witness, paths, profile                                             | @anthropic-ai/sdk                               | Claude Pro/Max subscription OAuth login, replacing Pi's native Claude login end to end; offers at session start to reuse local Claude Code credentials so even that login can be skipped. |
| sypi-applypatch        | -                                                                                     | -                                               | Model-gated edit adapter: exposes the freeform `apply_patch` envelope for models that prefer it.                                                                                          |
| sypi-ask               | board, width                                                                          | -                                               | One `ask_user` tool the agent calls mid-loop to ask the user 1-4 structured questions at once.                                                                                            |
| sypi-ast-edit          | -                                                                                     | -                                               | Structural code search and rewrite via ast-grep as one `ast_edit` tool (search, preview, apply).                                                                                          |
| sypi-atlassian         | board, oauth-code, oauth-device, paths, profile, width                                | -                                               | Jira + Confluence as one `atlassian` tool over Atlassian's hosted MCP server, with an auth board.                                                                                         |
| sypi-authnote          | llm-child                                                                             | -                                               | Surfaces which providers are actually authenticated on this machine at session start.                                                                                                     |
| sypi-bash-timeout      | profile                                                                               | -                                               | Gives every bash call a default timeout when none is set and caps over-long ones.                                                                                                         |
| sypi-budget            | board, profile, session-usage, tokens                                                 | -                                               | `/budget` board: preflight admission control, the cumulative window, and prompt-cache state.                                                                                              |
| sypi-cacheaudit        | profile                                                                               | -                                               | Deterministic, zero-LLM audit flagging volatile content in the prompt-cache stable prefix.                                                                                                |
| sypi-checkpoint        | board, checkpoint, git, review, toolcard                                              | -                                               | Shadow-repo safety net: snapshots after each successful write/edit/bash, with restore.                                                                                                    |
| sypi-code-intel        | profile                                                                               | -                                               | LSP intelligence as one `code_intel` tool (rename, diagnostics, defs/refs, hover, symbols, ...).                                                                                          |
| sypi-codegraph         | paths                                                                                 | -                                               | Native code graph as one `codegraph` tool (search, callers, callees, impact, dead-symbol, ...).                                                                                           |
| sypi-compaction        | context-fill, paths, profile                                                          | -                                               | Per-model cut points for the built-in trigger, tool-output pruning, model-driven self-compaction.                                                                                         |
| sypi-context           | board, paths, session-usage, width                                                    | -                                               | `/tokens` board: what is eating context now and what is saving it over time (`/context` alias).                                                                                           |
| sypi-debug             | profile                                                                               | -                                               | Agent-driven debugging as one `debug` tool over the Debug Adapter Protocol (launch, attach, ...).                                                                                         |
| sypi-digest            | paths, state                                                                          | -                                               | Session-start upstream digest: summarizes what moved on HEAD since you last looked.                                                                                                       |
| sypi-doctor            | gate, llm-child, paths, perm-client, profile                                          | -                                               | `/doctor` read-only health aggregator: provider auth, OAuth status, config validation, and more.                                                                                          |
| sypi-drift             | llm-child, profile                                                                    | -                                               | Encodes the ask-before-assume house rule as two hook-only nudges, no model-facing tool.                                                                                                   |
| sypi-effort            | board, paths, profile, state                                                          | -                                               | Thinking-level switcher across Pi's seven levels (off, minimal, low, medium, high, xhigh, max).                                                                                           |
| sypi-fff               | -                                                                                     | -                                               | Fast fuzzy file find: one `fff` tool turning a loose filename query into ranked repo paths.                                                                                               |
| sypi-goal              | -                                                                                     | -                                               | One persistent goal + continuation loop (`goal` write/read/clear), no todo list.                                                                                                          |
| sypi-google-oauth      | oauth-code, profile, provider-auth                                                    | -                                               | Declares Gemini CLI and Antigravity subscription logins; provisional, never run against a live account.                                                                                   |
| sypi-hashline          | -                                                                                     | -                                               | The one edit tool: content-hash-anchored edits, each line carrying a stable 8-hex anchor.                                                                                                 |
| sypi-inclean           | profile                                                                               | -                                               | Cleans the outgoing user message on Pi's `input` event: ANSI-strip plus optional filler removal.                                                                                          |
| sypi-jsonheal          | -                                                                                     | -                                               | Heals malformed tool-argument JSON at the `tool_call` seam so bad arguments skip a retry turn.                                                                                            |
| sypi-kimi-oauth        | paths, profile, provider-auth                                                         | -                                               | Adds Kimi subscription OAuth by declaring a provider-auth spec and re-registering the provider.                                                                                           |
| sypi-loopguard         | profile, session-usage                                                                | -                                               | Catches runaway repetition before it burns budget: two deterministic `tool_call` guards.                                                                                                  |
| sypi-mcp               | board, paths, profile, state, width                                                   | -                                               | One generic MCP client, connecting to the servers listed in the active profile.                                                                                                           |
| sypi-memory            | board, llm-child, paths, profile, width                                               | fastembed, sqlite-vec                           | Local vector memory: one `memory` tool (add/search, project or global scope), on-device embeds.                                                                                           |
| sypi-minimax-oauth     | oauth-device, profile                                                                 | -                                               | Adds MiniMax Coding Plan subscription OAuth (the provider is API-key only by default).                                                                                                    |
| sypi-mysql             | board, card, paths, profile, width                                                    | @napi-rs/keyring, mysql2, node-sql-parser, ssh2 | Read-only MySQL via an explicit connection registry: keychain creds, SSH tunnels, prod-unlock, allowlist.                                                                                 |
| sypi-netpeek           | secrets                                                                               | -                                               | Reads the browser's Network tab directly, so you stop pasting cURL and response bodies into chat.                                                                                         |
| sypi-notify            | profile                                                                               | @napi-rs/keyring                                | Fires a notification when a long turn finishes, so you get a ping when it is done.                                                                                                        |
| sypi-openrouter        | board, paths, profile                                                                 | -                                               | Per-model OpenRouter provider pinning: force a specific upstream provider for a given model.                                                                                              |
| sypi-osc               | profile                                                                               | -                                               | Terminal-native polish behind profile toggles: three OSC escape families, zero model tokens.                                                                                              |
| sypi-outclean          | profile                                                                               | -                                               | Compresses the model's own prose output to save input tokens.                                                                                                                             |
| sypi-permissions       | board, paths, perm-client, profile, secrets                                           | -                                               | Conditional allow/deny engine: a `tool_call` gate over the active profile's JSONL ruleset.                                                                                                |
| sypi-plan              | board, plan, toolcard, tui/form                                                       | -                                               | Editable plan preview that becomes the task list (Pi has no native `/plan`).                                                                                                              |
| sypi-playbook          | paths, profile                                                                        | -                                               | Playbook injection: small static task-specific snippets injected only on a deterministic trigger.                                                                                         |
| sypi-plumber           | paths, state                                                                          | -                                               | Query a large JSON/CSV blob or a captured tool response as SQL, returning only the rows you need.                                                                                         |
| sypi-profile           | board, paths, profile                                                                 | -                                               | Active-context switcher: which profile is active and what it turns on (extensions, skills, MCP).                                                                                          |
| sypi-prompt            | profile, prompt, prompt-dump                                                          | -                                               | Carries the composed system prompt - standing rules, model rule, style rules, opt-in docs - per turn.                                                                                     |
| sypi-queue             | deliver, paths, profile, state                                                        | -                                               | A type-while-working queue: capture input while the agent streams and feed it on the next turn.                                                                                           |
| sypi-redact            | paths, secrets                                                                        | -                                               | Lets the agent read `.env`/secret files (sees which keys exist) but masks values before the model.                                                                                        |
| sypi-report            | board, paths, width                                                                   | -                                               | On-the-fly bug reports: `/report <text>` files a report; board with copy-all and archive.                                                                                                 |
| sypi-rtk               | profile, rtk                                                                          | -                                               | Forces every bash command through the `rtk` token-killer proxy.                                                                                                                           |
| sypi-sandbox           | sandbox                                                                               | -                                               | Opt-in macOS filesystem sandbox (seatbelt) for the agent's bash tool.                                                                                                                     |
| sypi-scope             | profile                                                                               | -                                               | Scope and blast-radius guard: enforces the surgical-changes rule.                                                                                                                         |
| sypi-scratch           | paths, profile                                                                        | -                                               | A per-session throwaway workspace, always outside any repo, for intermediate and scratch files.                                                                                           |
| sypi-sessions          | board, width                                                                          | -                                               | Session-lifecycle commands, including `/exit` as an alias for the built-in `/quit`.                                                                                                       |
| sypi-skills            | board, paths, profile, width                                                          | -                                               | Pins Pi's native skills machinery to the sypi roots; the gate is `profile.skills`.                                                                                                        |
| sypi-slashguard        | -                                                                                     | -                                               | Stops unknown slash-command typos from silently reaching the model as chat text.                                                                                                          |
| sypi-slop              | board, paths, width                                                                   | -                                               | Scans a repo/diff/paths for AI-slop tells and reports them; `slop` tool plus editable rules.                                                                                              |
| sypi-statusline        | board, context-fill, paths, profile, session-usage, state, usage, usage-ledger, width | -                                               | The live HUD footer plus the `/usage` board over the subscription usage ledger.                                                                                                           |
| sypi-stdin             | deliver                                                                               | -                                               | Pipe a command's output into the session as its first turn (`cat error.log \| pi`).                                                                                                       |
| sypi-subagents         | board, subagents, tui/form, width                                                     | -                                               | Background subagents: one `agent` tool and `/agents` board, plus a seeded user-editable roster.                                                                                           |
| sypi-swagger           | paths, state                                                                          | @scalar/openapi-parser                          | Query an OpenAPI/Swagger spec without pouring the whole document into context.                                                                                                            |
| sypi-tasks             | board, markdown, paths, picker, width                                                 | -                                               | Native markdown task store, in-pi and repo-agnostic: one `tasks` tool (list/show/create/move/...).                                                                                        |
| sypi-theme             | board, paths, profile, tui                                                            | -                                               | The shipped theme library and `/theme`: semantic roles, contrast and colour-blind checks, honest 256/16.                                                                                  |
| sypi-tool-pair-guard   | -                                                                                     | -                                               | Strips orphan tool-result messages whose `toolCallId` has no matching assistant `toolCall`.                                                                                               |
| sypi-toolresult        | paths, state                                                                          | -                                               | Owns the `tool_result` seam: deterministic condensers shrink oversized, noisy, or empty output.                                                                                           |
| sypi-tools             | width                                                                                 | -                                               | Compact, role-themed rendering for Pi's seven built-in tools, re-registering them (adds none).                                                                                            |
| sypi-tracker           | profile, toolcard                                                                     | -                                               | Vendor-neutral issue tracker as one `tracker` tool; profile-picked backend, first row drives the GitHub CLI.                                                                              |
| sypi-verify            | gate, profile                                                                         | -                                               | Outcome-grounded verification: five deterministic, no-LLM guards on two Pi hook seams.                                                                                                    |
| sypi-view              | board, markdown, width                                                                | -                                               | Renders markdown inline in the chat via one `md` tool (a file path or raw content).                                                                                                       |
| sypi-web               | paths, profile                                                                        | @extractus/article-extractor, unpdf             | Key-free web access as one `web` tool: `fetch` turns a URL into readability-cleaned markdown.                                                                                             |

## Board UI convention

Every command that surfaces persistent, standing state opens a **board** on Enter
(Jarod approved 2026-07-21): a titled card mounted as a **centered overlay** floating
over the dimmed transcript, via `mountBoard(ctx, build, { height: "centered", title })`
(`core/tui/board.ts`) - `ctx.ui.custom(factory, { overlay: true, overlayOptions })`
under the hood, feature-detected with a graceful fallback to the old anchored mount on
a host too old to support overlays. Rows drill in; edits act in place. Because the
centered frame is wider than the old anchored strip, a board's content should be
**laid out to use that width** - columns, side-by-side detail - not mechanically
word-wrapped into a narrow single column.

`BoardHeight` has three values: `"centered"` (the default for interactive boards -
pickers, editors, selection, settings, `/tokens`, `/profile`, etc.), `"anchored"` (the
old `SelectList` mounted in place of the editor via
`ctx.ui.custom(factory, { overlay: false })` - the same code path Pi's own `/model`
picker uses), and `"full"` (full-height, screen-owning, the mouse seam).
**Exclusions stay anchored/pinned, not centered:** surfaces that must stay visible
_while work streams_, not a one-shot standing-state board - the subagent progress
widget (`setWidget` belowEditor), the statusline footer/header, the live `/subagents`
monitor, and any task/progress bar pinned to chat. A floating overlay would cover the
transcript mid-stream, which these surfaces must never do.

Mouse: full-height boards carry mouse support (wheel scroll, hover, click-select);
centered boards are **keyboard-first** - no mouse routing, since the
transcript behind them stays addressable and a modal card has no need for it.

Two other UI kinds are deliberately **not** boards and should not be confused with
one: **fast-path** (a single action on Enter, no picker - e.g. `/goal`) and
**dialog** (a transient native `select`/`input` or a floating form - e.g. `/ask` and
inline confirmations).

## UI kit - one way to display information and selections

Every extension displays information and selections the **exact same way**, through
the shared core UI kit; a local reimplementation of any kit surface is banned (L10:
the kit lives in core, an extension imports only core). The kit has three surfaces:

- **Card - `core/card.ts`.** `frameCard(header, body, hint, width, fg)` is the one
  bordered surface for a settled tool call: a rounded frame whose every
  line is built to exactly `width` columns (header truncates, hint drops - a border
  can never wrap). The collapsed card is header + footer only, plus a failure's
  first error line; the full payload sits behind ctrl+o with the standard
  `EXPAND_HINT` footer ("ctrl+o for full output"). `linesComponent(build)` is the
  standard width-clamped, per-width-cached `Component` wrapper every card renderer
  mounts through, and `Fg` is the theme-colouring function type (`theme.fg` or a
  test double).
- **Picker - `core/picker.ts`.** `pickValue(ctx, items, listTheme?, height?)` is the
  one closed-set submenu, mounted through `mountBoard` (Convention A), resolving the
  chosen value, Esc → `undefined`. Any enumerable answer (field, priority, status,
  ...) goes through it - never free-text input. `height` defaults to `"anchored"` for
  call sites that opt out (e.g. `core/tui/form.ts`'s multi-step flows); a
  standing-state picker passes `height: "centered"` to match the board convention
  above. `BOARD_MAX_VISIBLE` (12 rows) and `BOARD_LAYOUT` (primary column 12-48) are
  the standard geometry for **every** list, anchored or centered, boards included.
- **Board - `core/tui/board.ts`.** Every Convention-A board mounts through
  `mountBoard`, which wraps the inner component with `boardWithSeparator`: anchored
  boards get the one trailing separator row above the statusline, centered boards get
  a titled frame (`framedBoard`) instead. Either way it doubles as the open-board
  signal (`openBoardCount`).

Notify wording rides the same uniformity: `ctx.ui.notify` messages are one short
lowercase line - a past-tense receipt on success ("task created", "task → doing")
as `"info"`, and the caught `Error`'s message verbatim as `"warning"`.

These surfaces exist to serve people migrating from GUI apps, so they carry a UX
contract beyond looking uniform: plain-language wording, a visible key legend on
every interactive surface, no blank empty states, one legend/confirm/notify
format, defined narrow-width behavior, and keyboard-first input. That contract -
the rules a reviewer checks a UI-carrying diff against, plus a PR checklist - is
[`AGENTS.md`](../AGENTS.md) §UX contract; the kit and TUI layer (`core/tui/`)
implement it, this section is where they plug in.

Migrated exemplars: sypi-mysql (card) and sypi-tasks (picker + board
geometry). The remaining local copies (`frameCard`/`Fg`/`linesComponent` in
sypi-tools, sypi-atlassian, sypi-slop; ad-hoc pickers elsewhere) migrate
mechanically: delete the local copy, import the same names from their owning
core modules (`../../core/card.ts`, `../../core/tui/board.ts`).

## Declaring a provider login

Subscription logins are **described, not written**. `core/provider-auth` holds one
`ProviderAuthSpec` per provider - client id, token endpoint, grant, scopes, and the
identity headers the provider's official client presents - and compiles it into the
login, the refresh, and the `registerProvider` call. `installProviderAuth(pi, spec,
{ config })` performs the registration and records the spec in a central inventory
that `providerAuthSpecs()` enumerates.

Three grants are declarable: `device-code` (RFC 8628), `auth-code` (RFC 6749 with
PKCE and a loopback redirect), and `custom` for a provider whose grant is neither -
a custom grant supplies only the exchange and still inherits identity, refresh, and
credential handling. Three further hooks cover the rest of the variation seen in
practice: `adopt` reuses a session another first-party client already holds on the
machine, `refresh` overrides a non-standard token envelope, and `apiKey` derives the
wire key when it is not the raw access token.

**Identity headers a spec declares are a wire contract.** They are sent verbatim on
every auth request and merged into the provider's request headers; the subsystem adds
none of its own and normalizes nothing. Every transport - fetch, clock, randomness,
sleep, the flow implementations, the redirect capture, and the identity itself - is
injectable, so a provider suite runs with no network, no port, and no real machine
identity. sypi-kimi-oauth is the reference registration.

## Self-seeding of user-editable defaults

Each extension **self-seeds** its defaults on `session_start` - there is no separate
installer step. Every seeded resource is a plain, **user-editable** file loaded from
the extension's global directory under `~/.pi/agent/sypi/` at runtime, not a
bundled constant, so adding, editing, or removing one needs no code change. Seeding is
idempotent and **write-if-absent**, and a retired default is **migrated, never
overwritten**. Extensions that seed this way include sypi-profile (profiles),
sypi-permissions (rulesets), sypi-subagents (the role roster), sypi-skills
(skills), sypi-theme (the theme library), and sypi-slop (slop rules).
