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

## Migration scorecard

SyTUI is intended to be a better foundation for keyboard-first, data-dense
terminal applications, not merely another drawing API. Each pillar below has a
user-facing reason to migrate and a concrete proof target. A pillar is not
complete because a component exists; it is complete when the workflow is
usable, bounded, accessible, and testable through the public roots.

| Pillar                      | Why an existing TUI should switch                                                                                                                     | Proof target                                                                                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Five-minute start           | A new contributor can create, run, test, and package an app without learning host internals.                                                          | Generated starter builds from a clean directory, has one working action and input, and uses only `sytui`, `sytui/ui`, and test-only `@sytui/testing`.                                   |
| One public boundary         | Application code is insulated from terminal/parser changes and can be extracted later without rewriting scenes.                                       | Root-only imports, closed facade declarations, packed install, no numeric scene IDs, and no manual input subscriptions in the starter.                                                  |
| Keyboard-first command UX   | Commands, sequences, legends, pointer routes, and focus scopes stay consistent instead of drifting across widgets.                                    | One action registry drives keyboard, mouse, palette, and generated legend traces; sequences have bounded timeout, Escape cancel, and conflict diagnostics.                              |
| Production editor           | Developers can edit prompts, patches, logs, and code with the same guarantees as navigation.                                                          | Grapheme-safe movement, word/line/document motion, selection paint, undo/redo, clipboard policy, IME composition, viewport reveal, and bounded long-text tests.                         |
| Streaming content           | Agent output remains responsive while text, code, diffs, progress, and tool events arrive one byte or burst at a time.                                | Incremental Markdown/Transcript revisions, keyed updates, follow-tail, visible overflow receipts, 10k logical rows, and no quadratic prefix rebuild.                                    |
| Application catalogue       | Teams can assemble a complete dashboard or command tool instead of hand-building focus, modal, and disabled-state plumbing.                           | Layout, shell, forms, menus, tabs, trees, tables, palettes, overlays, status, charts, inspector, log, and virtualized surfaces share controllers, recipes, semantics, and parity tests. |
| Responsive by structure     | Narrow terminals preserve tasks and meaning instead of merely clipping a wide desktop layout.                                                         | 20/40/80/120-column traces verify readable labels, active focus, pointer targets, modal dismissal, and structural variants for every supported surface.                                 |
| Terminal safety             | A failed app should not leave raw mode, alternate screen, mouse, paste, or signal handlers behind.                                                    | Reverse-order teardown, aggregate cleanup errors, stale-route quarantine, monotonic clock recovery, safe OSC 8 schemes, POSIX PTY smoke, and route-specific receipts.                   |
| Semantic accessibility      | A terminal app can expose stable names, roles, values, actions, and live regions to assistive tooling and tests.                                      | Immutable semantic snapshots, role/state validation, focus transitions, stale-action rejection, redacted values, and one external accessibility-host experiment before stable release.  |
| Themeable without fragility | A design system can use semantic tokens, recipes, variants, aliases, ASCII, no-color, and capability fallback without terminal-specific conditionals. | Typed class utilities, token aliases, composed variants, inactive-capability short-circuiting, recipe parity, and frame tests across color depths.                                      |
| Deterministic testing       | Contributors can reproduce a visual/interaction failure without a real terminal, clock, locale, or network.                                           | `render`, semantic queries, `userEvent`, frame snapshots, packed public imports, fuzz/replay corpus, mutation-bound diagnostics, and one-worker focused suites.                         |
| Lightweight deployment      | Teams avoid a native toolchain and reduce supply-chain/runtime variance while retaining an escape hatch for hosts.                                    | TypeScript/Node 22/24 baseline, no install script or credential requirement, bounded allocations, exact package pins, and clean tarball consumers.                                      |
| Controlled extensibility    | Component libraries can add typed surfaces without process-global registries or private renderer mutation.                                            | Versioned extension range, capability manifest, bounded messages/output, app-local slots, fault isolation, and deterministic disposal.                                                  |

### Migration order for an existing application

1. Wrap the current state and render function in `createAppSource` and keep
   application resources outside the framework.
2. Replace hand-written command switches with the public action registry; keep
   command IDs stable while the view is migrated.
3. Replace bespoke text fields with `TextInputController`, `Editor`, or
   `Composer`, then add the injected clipboard and IME seams.
4. Replace custom list/table/tree focus code with the corresponding controller
   and one composite focus target; retain domain data in the application.
5. Replace ad-hoc colors and box drawing with semantic utility classes,
   recipes, theme aliases, and the ASCII/no-color profile.
6. Add the deterministic public test renderer before enabling a physical PTY;
   replay the same keyboard/pointer scenario against both.
7. Package the app from clean tarballs and record route/performance evidence
   before making a production support claim.

This order is deliberately incremental: a team can migrate one workflow at a
time, retain its existing domain model, and stop at a tested controlled
consumer without taking a dependency on unreleased host internals.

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

### August implementation-wave ledger

This ledger is intentionally more granular than the pillar scorecard. “Green”
means the behavior is covered by the local public-path tests; it does not mean
that an external terminal route or public release is authorized.

| Wave       | Scope                                                                                    | State                         | User-facing result                                                                                                             |
| ---------- | ---------------------------------------------------------------------------------------- | ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| DX-2a      | Starter, five-minute guide, offline packed consumer                                      | **Green**                     | A new app can start from `sytui` and `sytui/ui`, run one action, and test without private scene wiring.                        |
| UX-1a      | Semantic utility classes, token aliases, recipes, variants, ASCII/no-color fallback      | **Green / incubation**        | Tailwind-like authoring is available without a CSS runtime; the vocabulary remains intentionally bounded.                      |
| CMD-1      | Composite keymap inspection, sequence legend, conflict/deadline diagnostics              | **Green**                     | A command surface can expose the same keyboard contract to users and tests.                                                    |
| EDIT-1     | Hard-break offsets, grapheme-safe selection, viewport reveal, undo/redo, paste/IME seams | **Green baseline**            | Long and mixed-newline editor content remains addressable; host clipboard/IME evidence is still route-dependent.               |
| CONTENT-1a | Incremental Markdown, keyed rich content, bounded Transcript/LogViewer windows           | **Green baseline**            | One-byte and burst updates use bounded retained state and visible truncation/follow-tail semantics.                            |
| DATA-1     | Table/DataGrid/List/Tree structural variants and virtual windows                         | **Green for exercised paths** | Data-dense screens retain labels at 20/40/80/120 columns; deeper focus traces continue in incubation.                          |
| PERF-1     | Committed-frame workload, scene-byte and partial-write measurements, fail-closed budgets | **Green instrumentation**     | Local diagnostics no longer synthesize idle/CPU/RSS success; trusted admission remains external.                               |
| SAFE-1     | Route receipt matrix, stale-route quarantine, redaction, strict bounds                   | **Green simulated / POSIX**   | Unsupported or unobserved routes fail closed instead of being marketed as supported.                                           |
| EXT-1a     | App-local bounded custom surfaces and rich runs                                          | **Incubation**                | Extension authoring has a typed, resource-bounded direction; renderer bridge and API-range review must finish before freeze.   |
| SHOW-1     | Standalone public-facade showcase workbench                                              | **Green headless**            | A separate workbench exercises the public catalogue, rich content, controls, themes, responsive widths, overlays, and metrics. |

The remaining release-critical work is not hidden inside a feature ticket:
physical Windows/ConPTY, multiplexer, SSH/proxy, and suspend/resume receipts;
trusted Node 22/24 p95/RSS/queue evidence; external accessibility-host
experiments; lockstep versioned artifacts; an unrelated consumer; dogfood and
release candidates; and the stability window. Until those receipts exist, the
honest channel is controlled incubation alpha, not production support.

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
with a visible error/loading state before public beta.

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
the repository-only `sytui:release:evidence` diagnostic now verifies that
physical route receipts and trusted performance authority are either bound to
their evidence or reported as blocked. It deliberately makes no physical or
dedicated performance claim without those external receipts.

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
