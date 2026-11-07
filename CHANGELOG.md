# Changelog

## Unreleased

### Launch

- `npm run start` runs the built TUI in the current directory with a private
  per-user state directory; options after `--` pass through.
- Interactive clients no longer load the headless runtime and history migration
  modules before attaching; plugin contribution negotiation shares its protocol
  declaration without importing the runtime implementation.
- The `sypi` command starts through `dist/apps/tui/src/bin.js`, which starts the runtime
  while the client's modules load (about 0.5 s sooner to the first frame). The client
  still validates every argument and claims that runtime launch.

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
