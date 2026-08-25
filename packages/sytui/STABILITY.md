# SyTUI support and stability

This document is the current support boundary for the private SyTUI
incubator. It is deliberately more conservative than the implementation: a
green unit test does not by itself make a terminal, adapter, or package a
release commitment.

**Current posture:** private incubation alpha and controlled-consumer
candidate. SyTUI is not published to a registry, and no package is ready to be
called a stable public release. Every package currently reports version
`0.0.0` and `private: true`.

## Support levels

| Level                  | Meaning                                                                                                                                                          |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Supported (incubation) | The package is part of the intended core path and has a documented root contract. It is suitable for controlled private consumers, but its `0.x` API can change. |
| Experimental           | The package is useful for evaluation, but its lifecycle, compatibility, or performance contract is not release-ready. Do not make it a production dependency.    |
| Deferred               | The package is intentionally outside the current integration path. There is no support or compatibility promise.                                                 |

## Package status

| Package                 | Level                  | Intended use                                                   | Boundary                                                                                      |
| ----------------------- | ---------------------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `sytui`                 | Supported (incubation) | Preferred application facade                                   | Import the package root; use `createApp` or `runApp`.                                         |
| `@sytui/spec`           | Supported (incubation) | Versioned schemas, revisions, and conformance values           | Framework-, terminal-, and runtime-neutral contract.                                          |
| `@sytui/core`           | Supported (incubation) | Scene admission, layout/render values, lifecycle, and recovery | Headless; it does not own a TTY or terminal bytes.                                            |
| `@sytui/controllers`    | Supported (incubation) | Framework-neutral state and interaction controllers            | Headless; keyboard and pointer routes converge on semantic commands.                          |
| `@sytui/jsx`            | Supported (incubation) | Internal JSX runtime used by the facade                        | Use `sytui` and `sytui/jsx-runtime`; direct imports are not a consumer contract.              |
| `@sytui/primitives`     | Deferred               | Internal responsive-layout prototype                           | Conformance-only; not part of the application authoring path.                                 |
| `@sytui/ui`             | Supported (incubation) | Internal component catalogue used by the facade                | Use `sytui/ui`; direct imports are not a consumer contract.                                   |
| `@sytui/host-node`      | Supported (incubation) | Node input, terminal routing, writer, and teardown host        | Low-level host; ordinary applications should enter through `sytui`.                           |
| `@sytui/testing`        | Supported (incubation) | Deterministic component, frame, and user-event tests           | Development/test dependency; it does not replace a physical PTY test.                         |
| `@sytui/vue`            | Experimental           | Vue custom-renderer evaluation                                 | Vue `3.5.x`; promote only after lifecycle and semantic equality gates.                        |
| `@sytui/react`          | Experimental           | React custom-renderer evaluation                               | React `19.2.8` with `react-reconciler` `0.33.0`; no DOM shim.                                 |
| `@sytui/solid`          | Experimental           | Solid universal-renderer evaluation                            | Solid `1.9.x`; use the reactive client condition, not the server condition.                   |
| `@sytui/extension-sdk`  | Supported (incubation) | Declarative extension manifests and compatibility checks       | Use through `createSytuiExtensionAdapter`; package values remain bounded and value-only.      |
| `@sytui/extension-host` | Experimental           | Supervised extension lifecycle behind the public facade        | The caller must provide an isolated runner and execution gate; this is not a process sandbox. |

The supported list is a controlled-use list, not a claim that the packages
are semver-stable or ready for an unpinned public install.

## Runtime baseline

- **Node:** Node 22 and Node 24 LTS are the required validation baselines. The
  release metadata declares both evidence cells, and the SyTUI CI job runs the
  same gate on each. Other versions may work, but are unsupported until
  separately tested.
- **Package policy:** every SyTUI manifest enforces `engines.node` as
  `>=22 <25`.
- **Runtime shape:** TypeScript/Node only. Rust, Go, Wasm, native acceleration,
  and a native accessibility library are not requirements for the core path.
- **Authoring:** TSX uses `jsxImportSource: "sytui"`; the facade resolves the
  native runtime through `sytui/jsx-runtime`. It does not require React,
  Preact, a DOM, or a browser.
- **Terminal ownership:** one application owns one terminal lifecycle. Do not
  nest two raw-mode or alternate-screen owners.

## Terminal route matrix

Route selection is evidence-driven. `$TERM`, emulator names, or a peer's
identity never prove that optional control sequences are safe.

| Route                         | Implemented behavior                                                                                                                                                                        | Current claim                                                                              |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Direct POSIX TTY              | Uses a validated platform and `TERM`, raw mode, and a terminfo-named encoder profile. Direct mode can own alternate screen, bracketed paste, cursor, and mouse when the route permits them. | Supported for controlled use; a complete physical OS/emulator matrix is still pending.     |
| Windows ConPTY                | Uses ANSI VT through a validated ConPTY build (currently build `17763` or newer); missing or unsupported build evidence falls back to plain output.                                         | Supported for controlled use; physical ConPTY coverage is still pending.                   |
| Pipe, redirected, or non-TTY  | Uses the plain profile, emits control-free visible output, and does not enter raw mode or interactive terminal modes.                                                                       | Supported fallback; it is not an interactive TUI route.                                    |
| `TERM=dumb`                   | Uses the plain profile even when stream flags are otherwise optimistic.                                                                                                                     | Supported fallback.                                                                        |
| `tmux`, `zellij`, or `screen` | Uses a conservative peer floor. Optional mouse and bracketed-paste modes remain disabled unless route-scoped evidence enables them.                                                         | Supported degraded route; test the actual multiplexer before relying on optional features. |
| SSH route                     | Uses the same conservative peer floor as other non-transparent routes. Delayed or stale bytes are quarantined by route generation.                                                          | Supported degraded route; no claim about every SSH proxy or terminal emulator.             |
| Unknown or malformed evidence | Fails closed to the plain profile rather than guessing an ANSI route.                                                                                                                       | Supported safety behavior.                                                                 |

Kitty, iTerm2, WezTerm, Ghostty, and other emulators may work through the
direct POSIX route when their injected platform and terminal evidence is
valid. SyTUI does not yet promise emulator-specific graphics, Kitty keyboard
extensions, `modifyOtherKeys`, or every OSC feature. Those controls remain
bounded parser/encoder behavior until a physical compatibility matrix proves
them.

The parser has bounded handling for CSI, OSC, DCS, APC, UTF-8, paste, text,
mouse, focus, replies, resize, signals, EOF, and unsupported controls. A full
terminal-by-terminal semantic claim is intentionally narrower than that parser
surface.

## Lifecycle and error contract

1. `runApp`/`runSytuiApp` owns `SIGINT` and `SIGTERM` handlers for the duration
   of the run and removes them afterward. It also consumes raw Ctrl-C through
   the input path before application handlers see it.
2. `createApp`/`createSytuiApp` is caller-managed and installs no process
   signal handlers. Raw Ctrl-C still requests close through the input path
   unless `advanced.interrupts: { enabled: false }` is set. The same nested
   `advanced.interrupts` option selects caller-managed process signals for a
   high-level `runApp`/`runSytuiApp` invocation.
3. `close()` and `dispose()` share the close operation. Source subscriptions
   are detached and the optional source `dispose` hook is invoked at most once.
   Teardown restores owned modes in reverse order and reports failures rather
   than swallowing them.
4. Render, input, write, route, capability, and terminal failures use typed
   errors or typed receipts. Host errors expose a stable `code`, `expected`,
   `received`, and actionable `remedy`; a primary failure and cleanup failure
   are retained together as an `AggregateError`.
5. A run returns an explicit `closed`, `eof`, or `unavailable` outcome. An
   unobserved source refresh failure is available through `lastError`, and
   `whenIdle()` waits for queued source renders.

Applications own their state and external resources. SyTUI does not require
credentials, network access, an install script, a native binary, or a hidden
state directory for core rendering.

## Compatibility contract

- The current core contract is `sytui.core:0.8`. Contract `major.minor` is
  independent from package build versions; migrations branch on the contract
  revision, not the package patch number.
- Import package roots only. Internal source paths, workspace links, and
  repository `dist` directories are not consumer contracts.
- If a future release is separately authorized, its packages must be versioned
  and pinned in lockstep when they leave incubation. Adapter compatibility
  ranges remain separate from the core contract.
- Unknown critical features refuse with a typed remedy. Unknown optional
  capabilities remain explicit and are never silently treated as enabled.
- The packed-consumer check must pass from clean tarballs with no registry,
  network, credentials, lifecycle scripts, or workspace links.

### Keymap inspection package API migration

The package's `0.x` inspection API no longer exposes command definitions
through a layer's `commands` field. Update consumers to use `commandIds` for
stable identity and `bindings` for route details. `CommandKeymapInspection.truncated`
is required; when it is `true`, treat the snapshot as bounded and do not assume
it contains every command, binding, or diagnostic.

This is a package API migration within the incubation `0.x` surface, not a
change to the `sytui.core:0.8` wire/spec revision. Consumers must not branch on
that unchanged contract revision to select this shape. The package release note
and version transition will record the migration when a versioned package line
is authorized; until then, update the private package consumer directly.

## Current release contract

The machine-readable baseline is `release-metadata.json`. It is repository
metadata and is intentionally excluded from package `files` allowlists while
the package set remains private. The current package manifests stay at `0.0.0`
and `private: true`; this is an incubation safeguard, not a claim that the
packages are ready to publish.

- **Current channel:** `incubation-alpha` only. It is a private,
  controlled-consumer state with no public registry artifact or release
  authorization.
- **Versioning:** the package set remains `0.0.0` until a separate release
  decision authorizes a versioned line. Internal SyTUI packages must continue
  to use the same exact version and exact internal dependency pins.
- **Change policy:** the `0.x` API is not stabilized. Breaking changes are
  allowed with a migration note; deprecations document the replacement and
  removal target before removal.
- **Migration:** branch migration logic on the `sytui.core` contract
  `major.minor` revision and on-disk revision integers, never on a package
  patch or build number. Required unknown revisions refuse with a remedy;
  optional capabilities remain explicit and may degrade.
- **Promotion:** beta and stable are future proposals, not current channels or
  publication promises. Each would require a new metadata revision, fresh
  evidence, and an explicit release decision before any version or publication
  change.

The release checks must verify that the package set remains private, all
internal pins are exact, the Node engine range remains `>=22 <25`, and both
Node 22 and Node 24 evidence cells are declared before considering promotion.

Run `npm run sytui:release:evidence` for the repository-only release
diagnostic. It writes a fail-closed receipt and exits non-zero while physical
route or dedicated timing evidence is absent; a blocked diagnostic is
expected for this private checkout and must not be reclassified as support.

## Build, install, and run

There is no registry install yet. From the current checkout:

```sh
npm --prefix packages/sytui run build
npm --prefix packages/sytui run pack:check
```

The second command is the clean-install proof for the facade and its local
runtime closure. A consumer should use the documented `sytui` and `sytui/ui`
entrypoints, with `@sytui/testing` only in development. Do not make a private
workspace link look like a published install.

## SyPi handoff constraints

While SyTUI remains inside the SyPi repository:

- SyPi enters through `sytui`'s public facade. It must not depend on host
  implementation modules or package-private source paths.
- If SyPi already owns process signals or terminal modes, use `createApp` and
  pass one explicit handoff. Use `runApp` only when SyTUI owns the process
  signal boundary; a high-level runner that must leave signals with its caller
  uses `advanced.interrupts: { signalPolicy: "caller" }`. Never create nested
  terminal owners.
- The application source remains the owner of SyPi state, subscriptions, and
  resources; SyTUI only invokes the documented source lifecycle hooks.
- The SyTUI package graph must remain independent of SyPi product modules,
  state directories, credentials, and generated repository state. This makes
  later extraction a package move rather than a product rewrite.
- Before extraction, verify root-only imports, clean packed consumers,
  preserved MIT notices, and the exact `sytui.core` manifest revision and
  hashes. Extraction must not change the contract identity accidentally.

## Known release gaps

The following are intentionally not hidden by the supported package label:

- no public registry artifacts or authorized stable package version line yet;
- no complete macOS/Linux PTY, Windows/ConPTY, multiplexer, SSH-like, and
  proxied-stdio physical matrix;
- no two-week multi-user dogfood result or unrelated production-shaped
  consumer result;
- render metrics and diagnostics exist, but measured workload budgets are not
  yet a stable release gate;
- React, Solid, and Vue adapters have not established cross-adapter lifecycle
  and semantic equality; extension registration still requires a SyPi-owned
  manifest policy and isolated runner.

Until these gaps are closed and a clean release audit passes, describe SyTUI
as **private incubation alpha**, not stable production software.
