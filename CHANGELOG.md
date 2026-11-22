# Changelog

## Unreleased

### Tooling and the next client

- The repository uses pnpm (`packageManager` pin, `pnpm-workspace.yaml`, `pnpm-lock.yaml`);
  `package-lock.json` is gone. Setup, build, CI and the docs use `pnpm run ...`.
- `pnpm run setup` accepts a second SyTUI bundle: the single `sytui` package from source
  revision `36ffca6e5d8d772bdfca3be8cd1cd40efe255b9f`, cached under `.cache/sytui/<commit>/`.
- `apps/sypi` (`sypi-next`, `pnpm run start:next`) is the new SyTUI client: Full shell with
  gem header, seven design-system themes (extendable, loadable from a directory, switchable
  at run time) and configuration for theme, density, gem and labels.
- Session commands in `sypi-next`: `/cd` (`/move`) moves the session to another directory after
  a confirmation (the runtime serves one directory, so it exits and a runtime for the new one
  attaches; refused while a run is active or another client is attached), `/compact [instructions]`
  compacts before the next message and shows a marker with the summary in the transcript,
  auto-compaction at a configurable context share, context use in the status line, and
  `/side <question>` (`/btw`) asks the selected model on a side thread that never enters the
  conversation. New runtime requests: `client.context.compact.request`, `client.side.ask`,
  `client.side.cancel`, `client.runtime.retire`; the context readback gains an optional
  `summary`. Settings live under `session.*`.

### Provider routes

- Anthropic subscription, ChatGPT (Codex) subscription and OpenRouter report usage and
  rate-limit windows (`5h`, `7d`, per-model weekly, monthly/credit cycle) with the provider's own
  reset times as a typed `ProviderLimits` record (`packages/protocol/src/provider-limits.ts`),
  read from response headers, 429 `retry-after`, and each provider's usage/key endpoint.
  `ProviderAccounts.onLimits` emits a `provider.limits` event on change; `blockedUntil` is the
  time the runtime can auto-resume. Route labels: offline-tested (synthetic fixtures); not
  live-verified.
- `ProviderAccounts.models(id)` lists models with capabilities (tools, vision, context, effort and
  thinking levels, prices where published); OpenRouter accounts get privacy, fallback and
  tool-parameter routing defaults, with `only` and `sort` optional, so no provider-options JSON
  is hand-written.

### Run activity

- A core `todo` tool keeps a phased todo list per session (operations `init`, `start`, `done`,
  `drop`, `append`; states pending, in progress, done, dropped). Each accepted operation is
  journaled under `todos/` in the state directory, survives reload and emits `todo.updated`;
  an invalid operation is refused whole with a clear error.
- Built-in tools accept an optional `intent` sentence. The loop emits `run.intent` for every
  call, falling back to a verb and target ("Read note.txt") when the model gives none.
- Tool calls emit `tool.started` (start time and the command deadline), periodic `tool.elapsed`
  heartbeats and `tool.finished` with the final duration and outcome. The heartbeat interval
  is the `toolHeartbeatMs` runtime option (default 2000 ms, 0 disables).
- These events are additive replay-neutral frames; `packages/client` folds them into
  `session.activity`.

### Launch

- `pnpm run start` runs the built TUI in the current directory with a private
  per-user state directory; options after `--` pass through.
- Relaunching after the TUI was killed (kill -9, SIGHUP on window close) attaches to the
  runtime that outlived it, including one still starting, instead of failing with
  "private runtime credentials already exist".
- Interactive clients no longer load the headless runtime and history migration
  modules before attaching; plugin contribution negotiation shares its protocol
  declaration without importing the runtime implementation.
- The `sypi` command starts through `dist/apps/tui/src/bin.js`, which starts the runtime
  while the client's modules load (about 0.5 s sooner to the first frame). The client
  parses the arguments first with the client's own parser (never for `import-history`,
  attach mode or rejected arguments), claims that runtime launch, and stops it if the client
  then rejects the command line (such as a conflicting shortcut).
- `pnpm run start` keeps all state in one private home, `~/.sypi/` (`SYPI_HOME` overrides),
  and offers an explicit, verified, non-destructive migration from the old XDG state directory
  (`--migrate-state`, `--dry-run` previews).

### Unit test reliability

- Synchronize language-server readiness and plugin fixture registration before
  consuming their results; test process exits against the actual logical deadline.
- Memory lifecycle tests await terminal events within the test's overall deadline
  rather than imposing a separate four-second host-scheduling deadline.

### SYPI-504: React presentation and the SyTUI kit

- Full and Minimal render every workspace destination as a React view on one
  application root, built from the `@sytui/react` kit
  (Chip, NavItem, SearchField, Steps, ActionBar, RadioCard, StatusLine).
- Core actions are owned by the React views that draw them; stale or foreign
  action ids are refused with the same effect probes as before. Command ids and
  key bindings are unchanged.
- Settings opens as a navigation shell (General, Appearance, Layout, Profiles,
  Models & accounts, Tools & MCP, Keybindings, Privacy) at 100 columns or wider,
  with theme cards, a temporary theme preview and Ctrl+S to save. Narrower
  terminals keep the stacked editor.
- Search doubles as the command palette (Ctrl+P, `@commands`, `@settings`); Full
  also draws a top-bar Search field, Settings, Session and Inspect.
- Full uses kit navigation, rounded pager controls and a status line; the Inspector
  shows the profile and run state, with identity ids available through details.
- Minimal draws a single status line (context, queue, Stop) without a toolbar.
- Removed unused helpers left by the migration: `isContributionIdentity`,
  `serializeFileToolResult`, `isCommandReviewFailure`, `reviewFailureReason`,
  `contextCapacityText`, `prependCheckpoint`, `CommandUserApprovalResponse` and
  `McpContextViewAction`.
- Documentation (`README.md`, `docs/actions.md`, `docs/keyboard.md`) describes the
  Settings shell, palette navigation, Minimal status line and kit components.
