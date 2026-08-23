# SyTUI product roadmap

This is the product-first roadmap for making SyTUI a framework that a new
developer can install, author, test, and extend without knowing host internals.
SyTUI remains TypeScript/Node only. Rust, Go, Wasm, native accelerators, and
graphics backends are not gates for this roadmap.

## Product promise

An application should be able to use only `sytui` and `sytui/ui` to author a
TSX terminal application with state, commands, forms, rich text, streaming
content, responsive layouts, keyboard and pointer parity, accessibility, and a
deterministic test suite. The public facade owns terminal lifecycle; application
code owns state and resources. No private host classes, numeric scene IDs, or
manual subscription plumbing should be required for ordinary use.

## Current assessment

- **Incubation vertical slice:** complete. The local fast gate, packed
  consumers, showcase, and POSIX PTY smoke provide controlled-use evidence.
- **Developer experience:** usable for a controlled first consumer, but not
  frozen for public release. The facade, starter, typed errors, input
  attachment, class utilities, and packed declarations are covered by focused
  tests; first-run latency, closed prop typing, and a registry-style install
  remain hardening work.
- **Content framework:** the reusable Markdown, CodeBlock, Diff, Transcript,
  Composer, Progress, LogViewer, Inspector, Chart, forms, overlays, and
  responsive catalogue are present and exercised by the showcase. A
  production editor still needs the complete selection/undo/redo/IME/viewport
  contract, and the streaming workload must stay on the real public path.
- **Terminal confidence:** the pure TypeScript path, bounded parser/writer,
  safe OSC 8 policy, monotonic scheduling, and reverse teardown are covered by
  deterministic tests. Physical route receipts, trusted performance admission,
  and Node 24 execution remain external release gates.
- **SyPi handoff:** use a separate SyTUI-shaped consumer fixture first. Do not
  import SyPi modules or change SyPi product code during incubation.

## Evidence ledger

The following is the current distinction between what can be reproduced in a
clean checkout and what requires an authorized external environment. A green
local check never upgrades an external item to supported.

| Area                                 | Local evidence                                                                             | State                                                           |
| ------------------------------------ | ------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| Public facade and starter            | `packages/sytui/test`, packed starter/import tests, `examples/sytui-second-consumer`       | Green controlled-use path                                       |
| Catalogue and responsive rendering   | `packages/sytui-ui/test`, `examples/sytui-showcase/test` at 20/40/80/120 columns           | Green for exercised components; breadth continues               |
| Rich content and streaming           | Markdown/CodeBlock/Diff/Transcript/Composer/LogViewer tests and agent-console packed smoke | Green baseline; long-session budgets continue                   |
| Parser, writer, teardown, safe links | host/core parser, writer, lifecycle, OSC 8, and PTY smoke suites                           | Green simulated/POSIX smoke path                                |
| Adapter parity                       | React/Solid/Vue conformance fixtures                                                       | Experimental; no stable adapter promise                         |
| Performance admission                | diagnostics and mutation-bound artifact closure                                            | Fail-closed until trusted dedicated host evidence               |
| Terminal route matrix                | POSIX smoke plus route-capability fixtures                                                 | Physical macOS/Linux/ConPTY/mux/SSH/proxy/suspend cells pending |
| Publication and support              | private `0.0.0` lockstep manifests and clean local tarballs                                | No public release authorization                                 |

This ledger is intentionally checked in with the roadmap so a future release
review can replace a state only by adding the corresponding receipt, artifact,
or packed-consumer evidence.

## Execution order

### DX-1 — trustworthy public contract

1. Adapt internal failures to the exported `SytuiError` contract, preserving a
   bounded code, remedy, and cause without leaking host classes.
2. Make missing action handlers explicit typed failures; allow unmanaged
   commands only through an opt-in policy.
3. Separate `setState(value)` from `updateState(updater)` so function-valued
   state remains sound.
4. Close public component prop types while keeping unknown records internal to
   the JSX boundary.
5. Make the independent packed consumer use the current facade directly and
   add it to a sub-10-second contract gate.

**State:** substantially implemented for controlled consumers. The remaining
exit items are closed prop typing for every exported catalogue component and
a sub-10-second clean-install proof that does not inject every internal
tarball as a top-level dependency.

**Exit:** a clean packed consumer can render, invoke keyboard/pointer actions,
handle typed failures, and compile with typo-catching component props.

### DX-2 — ten-minute interactive starter

1. Generate an interactive counter/task app using `createAppSource`, one typed
   action, a controlled input, responsive rendering, and clean disposal.
2. Generate a deterministic `@sytui/testing` test that exercises the action,
   input, resize, and error path.
3. Stage generator output in a temporary sibling and rename only after every
   write succeeds; help/version exits successfully.
4. Keep the root facade small; move host-only options under `advanced`.

**State:** implemented and exercised by generated-starter build/import tests;
the generated example is intentionally small. Improve the default template
with an input attachment and a visible error/loading state before public
beta.

**Exit:** a fresh directory can build, test, and run a useful app without
reading implementation tests.

### Content-1 — SyPi-shaped streaming console

Add reusable, framework-neutral public surfaces (not SyPi names):

- `Markdown`, `CodeBlock`, `Diff`, `Transcript`, `Composer`, `Progress`, and
  `LogViewer` components;
- a bounded keyed transcript controller with append/update/trim/follow-tail;
- a real multiline editor with grapheme-safe movement, selection, undo/redo,
  viewport scrolling, paste, and composition/IME hooks;
- command palette, autocomplete, tool-state rows, and modal confirmation using
  the same action and focus contracts.

Create `examples/sytui-agent-console` as a packed-consumer fixture. It must use
only public roots and prove 1-byte/burst Markdown streaming, 10k logical
transcript rows with bounded materialization, editor/paste/palette/modal
behavior, semantic output, and 20/40/80/120-column readability.

**State:** the public consumer fixture and rich component surfaces are present;
editor completeness, long-stream incremental cost, and bounded overflow
observability remain active hardening work.

**Exit:** a SyPi-shaped app can be built and tested without importing SyPi or
duplicating host wiring; no dropped/duplicated input, idle frames, or unbounded
queues.

### Core-1 — layout, focus, and scale correctness

1. Replace high-offset virtual spacers with bounded chunks or a virtual-origin
   layout primitive; test offsets near 32,768, 65,536, and 1,000,000.
2. Give List/Table/Tabs/Tree one composite focus model with active-descendant or
   roving focus semantics and complete host traces.
3. Add a bounded `TreeController` with Left/Right/Up/Down/Home/End and parent /
   first-child traversal.
4. Move structural 20-column variants (records, sheet, command strip, linear
   editor, scroll tabs) into public components; remove parallel prototypes.
5. Extend semantic roles for forms, rows, cells, options, alerts, and controls.

**State:** high-offset virtualization, composite focus, Tree navigation,
expanded semantic roles, and the 20/40/80/120 matrix are implemented for the
exercised catalogue. Continue adding offscreen active-row, deep-tree, and
structural narrow-layout traces as new components land.

**Exit:** every public catalogue component preserves essential tasks at
20/40/80/120 columns and has matching keyboard, pointer, and semantic traces.

### Host-1 — safe terminal behavior and measured runtime

1. Use a monotonic default clock and bound rollback recovery so invalid input
   cannot hot-spin the reader.
2. Gate OSC 8 to safe URI schemes; unsafe links render without native
   activation and use app-owned handling when needed.
3. Decide and evidence Kitty keyboard, `modifyOtherKeys`, focus tracking, and
   IME composition; otherwise document them as deferred.
4. Add POSIX PTY, Windows/ConPTY, multiplexer, SSH-like, proxied-stdio, and
   suspend/resume receipts with exact teardown bytes.
5. Establish named p95/RSS budgets for no-op, one-cell, 1k/10k rows, long
   editor, stream append, parser flood, and partial-write recovery; require
   zero idle frames and bounded queues.

**State:** deterministic host safety and POSIX smoke behavior are implemented;
physical route receipts and trusted performance authority are deliberately
not claimed by this repository-only gate.

**Exit:** route behavior is conservative and documented, failures restore the
terminal, and performance claims come from reproducible named runs.

### Ext-1 — extensibility and catalogue maturity

1. Add app-local typed slots and bounded custom cell/rich-run surfaces; no
   process-global registries.
2. Ship coherent recipes for surfaces, buttons, inputs, panels, dialogs, menus,
   tables, status, error, loading, disabled, ASCII, and no-color states.
3. Add Select/Combobox, Checkbox/Radio/Switch, Menu/ContextMenu, Toast/Alert,
   ConfirmDialog, SplitPane, and LogViewer only with real behavior and tests.
4. Consolidate or remove the parallel `@sytui/primitives` prototype.

**State:** recipes, themes, component controllers, rich content, and the
packed showcase are available. The primitives prototype is being absorbed,
and the remaining catalogue families/typed slots must be finalized before
API freeze.

**Exit:** a third-party component library can use typed slots, themes,
controllers, and commands using public imports only.

### Release-1 — promotion, not architecture churn

**State:** pending by design. After the product slices pass: clean Node 22/24 packed consumers, versioned
lockstep artifacts, public docs and licenses, adapter parity decisions,
standalone extraction with unchanged spec identity, an unrelated consumer,
two-maintainer dogfood, two release candidates, and the 30-day stability
window. Until then the channel remains private incubation alpha.

## Non-negotiable acceptance

Every slice has package-local build/lint/format checks, focused tests with one
worker, a packed public-import check when the boundary changes, and an
independent Sol review. Do not run the aggregate hour-long gate for ordinary
iteration. No slice may modify SyPi product code, add a native toolchain gate,
or introduce a second renderer/input/action architecture.
