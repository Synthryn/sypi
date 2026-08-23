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

## Detailed work-package ledger

The pillar scorecard is short enough to use during a migration. This ledger is
the execution-level version: every row is a separately reviewable package of
behavior with its own public-path proof. A row is **green** only when its
listed evidence is reproducible from a clean checkout; a physical,
dedicated-host, or release row remains **blocked** until its external receipt
exists. Rows are ordered by dependency rather than visual prominence.

### Foundation and public contract

| ID    | Work package               | Concrete acceptance                                                                                                                                                       | Current state                         |
| ----- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------- |
| DX-01 | Root facade surface        | `sytui` exposes lifecycle, state, errors, and input attachment without host/parser/writer types in its declarations; compiled import and negative-boundary fixtures pass. | Green / incubation                    |
| DX-02 | Lockstep package graph     | Every published-root dependency is exact-pinned, archives contain license/notice/provenance, and a clean consumer installs only the requested root package.               | Blocked on versioned artifacts        |
| DX-03 | Starter generator          | Empty-directory generation is transactional, creates one working action/input/error path, emits a test, and leaves no partial files on failure/help.                      | Green / hardening                     |
| DX-04 | Error and failure boundary | Unknown values become bounded `SytuiError` data, aggregate causes are recursively redacted, and success values remain `null` rather than synthetic errors.                | Green / incubation                    |
| DX-05 | Public prop typing         | Exported catalogue callables reject typo keys for direct calls, while internal JSX normalization retains an unknown-record seam only at the boundary.                     | Hardening                             |
| DX-06 | Test authoring API         | `render`, semantic queries, frame queries, `userEvent`, resize, clipboard, and deterministic clocks cover the same public roots as production.                            | Green / incubation                    |
| DX-07 | Documentation contract     | README, API reference, stability matrix, starter, manifests, and generated declarations agree on current spec revisions and supported import paths.                       | Green; regenerate on revision changes |

### Commands, focus, and editor integrity

| ID      | Work package       | Concrete acceptance                                                                                                                                                                | Current state                            |
| ------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| CMD-01  | Action registry    | One typed registry drives keyboard, pointer, palette, accessibility actions, and failure results; missing handlers never silently succeed.                                         | Green / incubation                       |
| CMD-02  | Layered keymap     | Focus scopes, precedence, exact-vs-prefix matching, bounded sequence timeout, Escape cancellation, and context predicates have deterministic inspection traces.                    | Green baseline                           |
| CMD-03  | Keymap UX          | `KeyboardLegend` and command palette are generated from active bindings, show disabled/unavailable reasons, and preserve pointer/keyboard parity.                                  | Green baseline                           |
| CMD-04  | Composite focus    | List, table, tabs, tree, menu, and palette expose one reachable tab stop or a documented roving model; offscreen active rows are materialized and revealed.                        | Green for exercised paths; expand traces |
| EDIT-01 | Text model         | Grapheme-safe insertion/deletion and hard-break normalization preserve source offsets for LF, CRLF, CR, NEL, LS, and PS.                                                           | Green baseline                           |
| EDIT-02 | Motion model       | Character, word, line, document, vertical visual-line, Home/End, and platform Meta bindings are explicit and tested at boundaries.                                                 | Hardening                                |
| EDIT-03 | Selection model    | Forward/reverse multiline selections are painted with a non-color fallback, expose stable offsets, and never clamp an offscreen caret onto a glyph.                                | Hardening                                |
| EDIT-04 | History model      | Undo/redo groups edits predictably, has bounded history memory, survives rejected writes, and reports disposal/failure without mutating after teardown.                            | Hardening                                |
| EDIT-05 | Clipboard policy   | Copy/cut/paste use an injected bounded clipboard capability; rejected cuts preserve selection and accepted cuts return removed text atomically.                                    | Green baseline; OS adapters pending      |
| EDIT-06 | Composition/IME    | Host start/update/end events (including standalone commit) reach the controller without preconditioning; preedit, replacement, selection, undo, and cancel are covered.            | Hardening / route-dependent              |
| EDIT-07 | Editor viewport    | Explicit top/left/height windows render each logical line consistently, reveal the caret, and return no cursor when a manually scrolled caret is outside the admitted cell window. | Green baseline; widen corpus             |
| EDIT-08 | Editor integration | The packed agent-console uses attachment refs rather than numeric IDs and exercises selection, clipboard, undo, IME, autocomplete, and cancel in one public-path scenario.         | Incubation                               |

### Rich content and data surfaces

| ID         | Work package          | Concrete acceptance                                                                                                                                          | Current state                                     |
| ---------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------- |
| CONTENT-01 | Incremental Markdown  | Append-only chunks do not reparse the retained prefix; fenced code uses the canonical CodeBlock implementation and all truncation is visible.                | Green baseline; long-session proof pending        |
| CONTENT-02 | Code and syntax       | Token budgets degrade to a bounded marker/fallback instead of throwing; themes and semantic text remain deterministic under malformed input.                 | Hardening                                         |
| CONTENT-03 | Diff rendering        | Intraline work has a component-wide budget, falls back to line-level spans, and never allocates an unbounded LCS matrix.                                     | Hardening                                         |
| CONTENT-04 | Transcript model      | Keyed append/update/trim/follow-tail has bounded entries/bytes, stable revisions, observable overflow, and idempotent dispose.                               | Green baseline; stress evidence pending           |
| CONTENT-05 | Composer and progress | Loading, cancel, submit, autocomplete, progress, and error actions are identical from keyboard and pointer routes; scroll cannot submit.                     | Green / parity expansion                          |
| CONTENT-06 | Log and inspector     | LogViewer/Inspector expose bounded diagnostics, cycle-safe traversal, redacted values, filter/sort, and useful empty/error states.                           | Green baseline                                    |
| DATA-01    | Virtualization        | 1k/10k/1m logical sources use bounded materialization, chunked/virtual origins, stable revisions, and valid high-offset render/hit geometry.                 | Green for exercised paths; stress expansion       |
| DATA-02    | Table and DataGrid    | Columns, rows, cells, headers, sorting/selection, record-mode narrow layout, and active-row reveal are semantic and responsive.                              | Incubation                                        |
| DATA-03    | Tree navigation       | TreeController supports expand/collapse, parent/child, visible Up/Down, Home/End, disabled rows, cycle bounds, and pointer target identity.                  | Green baseline; deep-tree traces pending          |
| DATA-04    | Catalogue breadth     | Forms, menus, tabs, overlays, feedback, charts, inspector, split panes, breadcrumb, and states each have controller, recipe, semantics, and parity fixtures. | Green for shipped set; remaining families pending |

### Styling, themes, and accessibility

| ID       | Work package           | Concrete acceptance                                                                                                                                              | Current state                     |
| -------- | ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| STYLE-01 | Utility compiler       | `className` utilities are closed, compose without template blowups, support token aliases, and fail at admission with actionable diagnostics.                    | Green / hardening                 |
| STYLE-02 | State variants         | Focus, focus-within, active, selected, disabled, loading, danger, and monochrome variants derive from committed interaction state in the single projection pass. | Green baseline                    |
| STYLE-03 | Recipes and slots      | Built-ins and third-party surfaces share typed recipes, density/size/tone variants, ASCII/no-color fallback, and app-local slot overrides.                       | Incubation                        |
| A11Y-01  | Semantic vocabulary    | Roles for forms, rows, cells, options, radio, switch, alert, live regions, and relationships are revisioned and projected accurately.                            | Green baseline / contract evolves |
| A11Y-02  | Bridge negotiation     | Inbound legacy snapshots validate role vocabulary by source revision; outbound snapshots downgrade only when lossless and otherwise refuse with a remedy.        | Green simulated                   |
| A11Y-03  | Native host experiment | One real UIA, AX, or AT-SPI host round-trips focus, value, selection, action, and live-region updates; unsupported hosts remain text-only.                       | Blocked on external host          |

### Terminal, performance, and release

| ID      | Work package               | Concrete acceptance                                                                                                                                                          | Current state                            |
| ------- | -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| HOST-01 | Parser and reader          | Split CSI/OSC/DCS/APC/paste input is lossless, bounded, stale replies are quarantined, and clock rollback cannot hot-spin or drop data.                                      | Green simulated                          |
| HOST-02 | Lifecycle and signals      | Alternate screen, raw mode, mouse, paste, keyboard, cursor, and signal handlers restore in reverse order across success, error, EOF, interrupt, suspend, and repeated close. | Green simulated/POSIX                    |
| HOST-03 | Route matrix               | Named receipts cover POSIX, Windows/ConPTY, tmux, zellij, screen, SSH PTY/no-PTY, proxied stdio, shaped delay, and suspend/resume with exact transcript bytes.               | Blocked on physical runners              |
| HOST-04 | Safe output                | OSC 8 allows only explicit safe schemes; unsafe links are inert; colors/Unicode lower according to admitted capability and profile.                                          | Green simulated; physical colors pending |
| PERF-01 | Workload corpus            | No-op, one-cell, 1k/10k rows, long editor, stream append, parser flood, partial write, and idle workloads exercise the real public path.                                     | Green instrumentation                    |
| PERF-02 | Trusted measurements       | Dedicated Node 22/24 hosts provide externally admitted p95, RSS peak, CPU, queue peak, and zero-idle receipts bound to commit, tarballs, and thresholds.                     | Blocked on trusted host                  |
| PERF-03 | Regression policy          | Missing or over-budget evidence fails release admission; local diagnostics remain useful but cannot relabel themselves as dedicated evidence.                                | Green fail-closed policy                 |
| EXT-01  | Extension SDK              | Versioned API range, capability manifest, bounded messages, app-local typed slots, fault isolation, and deterministic disposal are documented and tested.                    | Incubation                               |
| REL-01  | Extraction and publication | Private packages become a versioned lockstep set only after unchanged spec identity, licenses, declarations, tarball consumers, and migration notes pass.                    | Blocked by design                        |
| REL-02  | Dogfood and adapters       | An unrelated consumer, React/Solid/Vue parity decision, two maintainers, and a documented rollback/recovery exercise complete on supported runtimes.                         | Blocked                                  |
| REL-03  | Stability window           | Two release candidates, 30 days of observed use, no unresolved P0/P1, and explicit release authorization precede any public support claim.                                   | Blocked                                  |

### Slice definition of done

For every package above, “done” means: (1) the public API is typed without
private imports; (2) empty, loading, error, disabled, narrow, Unicode, and
no-color states are covered; (3) keyboard and pointer routes converge on one
action result; (4) semantic and frame evidence agree; (5) bounds are measured
or fail closed; (6) disposal is idempotent and reports cleanup failures; and
(7) a packed consumer or an explicitly external receipt proves the claimed
boundary. This prevents a visually impressive component from being counted as
complete while its focus, error, package, or terminal contract remains hollow.

## Industry-scale expansion backlog

The ledger above describes the current public contract. This backlog is split
into small, independently reviewable packages so that “full framework” does
not become one untestable feature ticket. Every package must either land with
a focused public-path test or remain explicitly marked planned/blocked; a demo
alone never promotes a row.

### Authoring and editor depth

| ID        | Package            | Exit evidence                                                                                                                                                              |
| --------- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| AUTHOR-01 | Prompt editor      | Controlled multiline input with grapheme-safe motion, hard-break normalization, selection paint, history, clipboard, IME, and caret-following viewport at all four widths. |
| AUTHOR-02 | Completion model   | Bounded prefix/fuzzy completion source, highlighted match spans, keyboard and pointer selection, cancellation, stale-result rejection, and an empty/error state.           |
| AUTHOR-03 | Command palette    | Layer-aware command catalog, fuzzy keyword ranking, disabled/unavailable reasons, sequence hints, preview text, and action failure receipts.                               |
| AUTHOR-04 | Keymap layers      | App, modal, component, and user-remap layers with exact/prefix conflict inspection, leader sequences, timeout, Escape cancellation, and generated legends.                 |
| AUTHOR-05 | Clipboard adapters | Application clipboard capability, terminal OSC 52 capability, host-native optional adapter, size/privacy policy, and copy/cut/paste parity without silent loss.            |
| AUTHOR-06 | Undo/redo journal  | Bounded edit journal with coalescing, selection restoration, rejected-write preservation, disposal behavior, and deterministic replay fixtures.                            |
| AUTHOR-07 | Search and replace | Literal/regex modes with bounded match counts, incremental navigation, replacement preview, undo grouping, and Unicode-safe offsets.                                       |
| AUTHOR-08 | Editor diagnostics | Cursor/selection/viewport debug snapshot, redacted source preview, stale-revision detection, and a minimizable scenario export for failing edits.                          |

### Data, navigation, and content

| ID         | Package              | Exit evidence                                                                                                                                           |
| ---------- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| DATA-05    | Responsive records   | Table/DataGrid record mode preserves every required label/value/action at 20 columns and exposes row/cell/header semantics.                             |
| DATA-06    | Tree navigation      | Visible-parent traversal, disabled-item skipping, Home/End, expand/collapse, pointer target identity, cycle bounds, and deep-indent clipping.           |
| DATA-07    | Virtual data sources | 1k/10k/1m source conformance with bounded materialization, high-offset origin math, active-row reveal, stable keys, and source-access counters.         |
| DATA-08    | Sort/filter model    | Typed column descriptors, stable multi-sort, bounded filter predicates, empty/error/loading states, and deterministic snapshots.                        |
| DATA-09    | Split panes          | Keyboard resizing, minimum/maximum constraints, collapse/restore, narrow structural fallback, pointer divider hit testing, and persisted layout opt-in. |
| CONTENT-07 | Markdown stream      | Append-only parser checkpoints, fenced-code provider parity, link policy, visible truncation, incremental metrics, and 1-byte/burst replay.             |
| CONTENT-08 | Code surface         | Language-neutral token provider, aggregate budget fallback, line numbers, horizontal viewport, copy selection, and semantic source summary.             |
| CONTENT-09 | Diff surface         | Intraline budget, side-by-side/unified modes, foldable unchanged regions, selection/copy, binary/large-file fallback, and operation receipts.           |
| CONTENT-10 | Transcript surface   | Keyed append/update/trim, follow-tail lock, tool-state rows, visible overflow markers, pagination/replay, and idempotent disposal.                      |
| CONTENT-11 | Log viewer           | Level/filter/search controls, virtualized rows, wrap policy, follow-tail, pause/resume, redacted metadata, and export-safe selection.                   |
| CONTENT-12 | Rich text links      | Safe scheme admission, app-owned activation callback, terminal-output fallback, link hit testing, and no native file/command execution.                 |

### Catalogue, themes, and accessibility

| ID         | Package                | Exit evidence                                                                                                                                          |
| ---------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| CATALOG-01 | Form controls          | Select, Combobox, Checkbox, Radio, Switch, FormField, validation, disabled/loading states, and correct option/control semantics.                       |
| CATALOG-02 | Navigation controls    | Menu, ContextMenu, Tabs, Breadcrumb, Tree, and CommandPalette share one focus/action model and keyboard/pointer trace.                                 |
| CATALOG-03 | Feedback controls      | Alert, Toast, Status, Progress, Empty, Loading, Failure, and ConfirmDialog have recipes, live-region policy, and safe dismissal.                       |
| CATALOG-04 | Layout controls        | Box/Row/Column/Stack/Panel/Sidebar/AppShell/SplitPane have bounded layout, narrow structural alternatives, and no hidden focus targets.                |
| CATALOG-05 | Recipe system          | Built-ins and custom components consume the same typed recipes, token aliases, utility aliases, density/tone variants, and ASCII/no-color fallbacks.   |
| CATALOG-06 | Extension slots        | App-local typed slots validate cell/style/semantic output, enforce resource limits, isolate failures, and dispose deterministically.                   |
| A11Y-04    | Semantic parity        | Every public control has role/name/value/state/action projections, stable relationships, redacted values, and keyboard/pointer parity fixtures.        |
| A11Y-05    | Accessibility bridge   | Revision negotiation is loss-aware, outbound snapshots downgrade only when valid, and one real UIA/AX/AT-SPI experiment is receipt-bound.              |
| A11Y-06    | Screen-reader workflow | Focus, announcement, value change, selection, dialog open/close, and live-region behavior are verified on a named host; unsupported hosts fail closed. |

### Host, operations, and ecosystem

| ID      | Package                | Exit evidence                                                                                                                                                      |
| ------- | ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| HOST-05 | Capability negotiation | Startup probes are correlated, bounded, route-scoped, and never leak replies into app input or rendered text.                                                      |
| HOST-06 | Lifecycle matrix       | Success, error, EOF, Ctrl-C, SIGTERM, SIGHUP, suspend/resume, repeated close, and short-write teardown restore every owned mode.                                   |
| HOST-07 | Physical routes        | POSIX PTY, Windows/ConPTY, tmux, zellij, screen, SSH PTY/no-PTY, proxied stdio, and shaped-delay receipts bind exact environment and bytes.                        |
| HOST-08 | Unicode profiles       | Pinned Unicode data/profile, narrow/CJK ambiguous widths, combining/ZWJ/Indic/Thai/CJK fixtures, and route-specific fallback evidence.                             |
| PERF-04 | Real workload runner   | Markdown/transcript/editor/virtual-list/parser/partial-writer/idle workloads execute the public path with measured queue, CPU, RSS, p95, and source-access data.   |
| PERF-05 | Trusted admission      | Dedicated Node 22/24 receipts are externally admitted, commit/tarball/threshold bound, replay resistant, and fail closed when missing.                             |
| PERF-06 | Regression policy      | Named thresholds, zero-idle policy, bounded queues, and artifact closure are enforced in release CI without self-authenticated evidence.                           |
| DX-08   | Starter templates      | Minimal, dashboard, data-browser, agent-console, and extension templates all use only supported public roots and include tests.                                    |
| DX-09   | API documentation      | Generated declarations, examples, migration notes, support matrix, troubleshooting, and package import paths are compiled from the same release graph.             |
| DX-10   | Packed install         | Empty consumer installs only the requested public root from a local registry fixture under Node 22 and Node 24, then renders and dispatches a scenario.            |
| EXT-02  | Extension SDK          | Versioned API range, capability manifest, bounded host messages, supervised faults, quotas, and deterministic cleanup are proven with a hostile extension fixture. |
| REL-04  | Public beta            | Versioned lockstep artifacts, license/provenance, adapter decision, migration guide, rollback plan, and authorized release receipt.                                |
| REL-05  | Dogfood window         | Unrelated consumer, two maintainers, repeated upgrades, rollback/recovery, and at least two release candidates over the stated observation window.                 |

This expansion backlog is deliberately ambitious. It gives SyPi a route to a
complete, beautiful, and safer framework without claiming that the current
incubation artifacts already satisfy physical-host or public-release gates.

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
