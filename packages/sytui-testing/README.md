# @sytui/testing

Owns deterministic scenarios, replay, evidence hashes, structural diffs, golden
authorization, headless host helpers, and the native-free Tier A benchmark
harness. Tests use injected time, routes, capabilities, and external results
rather than ambient process state.

P0-05 provides a pure scenario loader and replay projection. It validates the
closed `scenarios:0.2` contract, canonicalizes one stable identity, advances a
virtual clock, consumes a seeded PRNG, records all six event kinds, and routes
every event through an optional injected replay target without opening a
terminal or sleeping. Evidence is emitted only when the target supplies a
class-specific observation; otherwise the class is recorded as unavailable.
The target receives a frozen scenario context containing contract, seed,
Unicode/theme profile, route, and capability identities.

Golden updates require a non-empty reason, the exact contract revision, a
profile version, and an explicit reviewed diff. Use `npm run golden:update --
--input ... --output ... --reason ... --contract scenarios:0.2 --profile ...
--reviewed-diff` from this package; the command prints the readable diff and
refuses incomplete authorization.

P0-07 also provides a deterministic evidence-localization suite. It runs
isolated semantic, cell/layout, and encoder/session mutations, records the
first changed evidence layer, and rejects unrelated golden churn. The suite
requires at least 28 of 30 seeded defects to localize correctly.

P1-10 exports `runTierABenchmarks`, which covers W00-W04 and W07-W09 through
the memory host, Unicode renderer, CellFrame composer, controllers, and native
JSX runtime. Every record is checked against `BenchmarkResult` from the closed
`traces:0.2` contract and carries an artifact and correctness hash. The local
environment is explicitly marked undedicated: measurements are diagnostic and
reproducible, but wall-time budgets are not claimed or enforced until the
dedicated hosts required by TECH.md exist. No terminal, PTY, native binary,
network, credential, wall-clock sleep, or global timer replacement is used.
The `allocations` counter is a deterministic bounded object-work estimate from
the workload, not a claim about VM allocator events; RSS is sampled from the
owning process.

`runRenderBudgetDiagnostics` measures the reference renderer across no-op,
one-cell, 1k-row, virtualized 10k-row, long-editor, and stream-append
workloads. It reports sample percentiles, stage timings, correctness hashes,
and optional diagnostic-only p95/max budgets. Limits are reported as within or
over budget; they are never enforced as a release gate. The 10k-row case uses
the public `VirtualList` and `renderVirtualList` APIs with a lazy keyed source.
It walks fixed scroll offsets, resizes, replaces the source, and records
monotonic revisions and invalidation reasons while materializing only the
viewport plus four-row overscan on each side (at most 48 rows). Each frame goes
through the public scene/layout/interaction/Unicode/CellFrame pipeline, and its
frame hash is included in the correctness evidence. Its coverage record says
`windowing: "framework-owned"`, `frameworkVirtualization: "core-virtual-list"`,
and `lazySourceAccess: "materialized-range"`; source access counts prove that
the 10,000 logical rows are not eagerly materialized. Timing and memory remain
diagnostic rather than release gates.

The named TypeScript workload matrix reports p95 microseconds, peak RSS, queue
shape, and idle-frame evidence. An `over-threshold` result is visible diagnostic
evidence on a normal machine. `thresholdsEnforced` stays false and the report's
gate is `blocked` until a caller supplies an accepted, timing-gated dedicated
environment manifest. The gate also requires the host's pinned monotonic clock,
process resource sampling, and at least 30 samples; injected clocks and missing
manifests can never produce a green timing claim. Pass `enforceThresholds: true`
to turn a blocked or failed gate into a `NamedPerformanceFailure`.

The dedicated evidence is a capability receipt, not a way to label local
measurements as physical results:

```ts
const report = await runNamedPerformanceBenchmarks({
  dedicatedEvidence: { manifest, environmentId: "linux-x64-dedicated" },
  enforceThresholds: true,
});
```

The manifest must be hash-valid, available, dedicated, timing-gated, and free
of unresolved limitations. Local runs should omit it and retain their fast
diagnostic mode.

The repository-owned dedicated lane runs the complete release matrix and
writes an immutable-shaped receipt only after every enforced budget passes:

```sh
npm run sytui:build
node scripts/sytui/p4-04-performance.mjs -- \
  --manifest "$SYPI_CODING_AGENT_DIR/artifacts/P4-04/environment-manifest.json" \
  --output "$SYPI_CODING_AGENT_DIR/artifacts/P4-04/performance-evidence"
```

The lane measures no-op, one-cell, Markdown streaming, editor, and 10k-row
virtualization with at least 30 monotonic samples, process CPU/RSS counters,
idle-frame counts, and queue peaks. Missing manifests, incomplete matrices,
missing resource samples, or over-budget results fail before replacing an
existing receipt. Local diagnostics remain a one-sample or three-sample path
and never become a performance claim.

The package `test` command runs the complete large benchmark and equivalence
corpora. The standalone SyTUI fast gate uses `test:fast` for ordinary package
feedback and leaves those opt-in corpora to the explicit package test command;
run both before release admission.

## Physical route and accessibility evidence

`runPhysicalRouteMatrix` is a deterministic, side-effect-free release matrix
for POSIX PTY, ConPTY, tmux, Zellij, GNU Screen, SSH, proxy, suspend/resume,
Termux phone-sized viewports, and native AT-SPI, UIA, and AX backends. It does
not inspect the host or infer support from an installed executable. A worker
must supply every declared capability and a matching externally verified release
receipt before a case can claim a physical or native accessibility route. A
structurally valid receipt is diagnostic data until it has passed
`verifyPhysicalRouteReceipt`; the verifier is expected to validate the signed
canonical payload with the pinned trust anchor used by the release control
plane. The returned receipt is opaque to the matrix (a copied or hand-built
object cannot carry its admission brand). Missing workers, unprovisioned
bridges, and unsupported platforms remain conditional or unavailable with an
executable next command.

Feed receipts from the dedicated route admission lane rather than constructing
them in a consumer:

```ts
const report = runPhysicalRouteMatrix({
  testDate: "2026-08-24",
  implementationCommit,
  fixtureDigest,
  observations: workerObservations,
});
```

Use `createPhysicalRouteReceiptBinding` and
`serializePhysicalRouteReceiptPayload` in the dedicated worker when signing,
then admit the worker result with an Ed25519 (or release-policy equivalent)
verifier:

```ts
const binding = createPhysicalRouteReceiptBinding(target, input, capabilities);
const trusted = verifyPhysicalRouteReceipt(receipt, binding, {
  issuer: "sytui-controlled-ci",
  keyId: "route-worker-01",
  trustAnchor: "control-plane-root-01",
  trustAnchorDigest: pinnedTrustRegistryDigest,
  verifySignature: (payload, signature) => externalVerifier.verify(payload, signature),
});
```

Only `trusted` may be placed in a passing observation. Do not implement
`verifySignature` by comparing fixture strings or accepting a caller-provided
boolean; that would turn self-attested hashes into release evidence. Local and
credentialless runs should leave `observations` empty or include unadmitted
receipts for diagnostics. Their report is intentionally not production
evidence; the release gate still requires its independently authenticated
admission and current-commit binding.

P3-08 adds bounded diagnostics without adding terminal ownership. `minimizeScenario`
uses a deterministic failure predicate and a hard evaluation/pass budget to
remove events while preserving the predicate. `serializeReplayArtifact` and
`formatReplayDiff` provide stable, payload-free replay records and readable
outcome diffs. Replay evidence is canonicalized and deeply immutable before it
is hashed. Redacted mode replaces unknown text and keys, strips control/bidi
characters, and bounds depth, entries, and strings; `privacyMode: "full"` is
an explicit bounded opt-in, while malformed modes are rejected.

`createPhaseProfiler` requires an injected microsecond clock for reproducible
phase measurements. `runDoctor` reports route, capability, Unicode-profile, and
scenario findings from declarations; it does not claim physical terminal
support. `createTraceViewer` accepts only closed `TraceRecord` and `TraceGap`
values and exposes a read-only text model. `createTraceInspector` is an
optional bounded request queue over that model. Malformed requests,
disconnects, queue saturation, viewer exceptions, and synchronous or
asynchronous transport failures fail closed inside the inspector. Accepted
queued requests receive explicit terminal failure responses on disconnect; no
render, input, scheduler, or restoration callback is accepted by its public
API.

## Packed consumer check

Run `npm run pack:check` to build this package and its local runtime closure,
install their tarballs in a fresh offline consumer, and verify that imports
resolve from the consumer rather than workspace links or repository `dist`.

## Component tests

`testRender` (also available as `renderComponent`) renders one JSX component
through the canonical SyTUI scene and frame pipeline. Its output includes
semantic, accessibility, frame, and interaction projections; `renderer.user`
provides deterministic keyboard, text, paste, pointer, resize, flush, and idle
events. Each input method returns a promise and waits for its callback and
scheduled render to settle; concurrent input calls run in submission order.
`resize` accepts either `{ columns, rows }` or `(columns, rows)`, and a resize
callback is awaited before the new frame is returned. `flush` returns the latest
output after pending work; `idle` settles the same work without returning an
output. `renderer.screen` exposes the current visible `text`, `captureText`,
`queryByText`, and accessibility-backed `getByRole` helpers. `waitFor` and
`waitForText` retry only within a bounded microtask budget, so tests never sleep
or depend on a wall clock. Call `dispose` when the test ends; repeated disposal
is safe, including while an input callback is pending.

Semantic commands use a strict action policy by default. Register a command in
`actions` or `actionRegistry` before sending keyboard or pointer input; an
`onCommand` callback is an observer and does not satisfy the semantic handler
requirement. A render-only test may explicitly set
`actionPolicy: "allow-unmanaged"` to inspect frames and send non-asserting
interactions without registering handlers. Do not use that opt-in to test
application behavior: unmanaged commands are intentionally not executed.

```ts
const renderer = testRender(MyComponent, { viewport: { columns: 80, rows: 24 } });
await renderer.user.keyboard("Enter");
await renderer.user.text("draft");
await renderer.user.paste("clipboard");
await renderer.user.pointer({ action: "press", column: 2, row: 1 });
await renderer.user.resize(100, 30);
await renderer.user.flush();
await renderer.user.idle();
renderer.dispose();
renderer.dispose(); // safe and idempotent
```

## R1-06 bounded soak evidence

`runSoakBenchmarks` is the bounded-memory stress harness for the takeover
surface. It exercises 32k streamed entries, million-row virtual scrolling,
rapid pointer activation, 256 resize events, repeated frame rendering, and a
million-line virtual document. Every workload uses public SyTUI core or
controller APIs and reports logical work, retained items, source calls, peak
RSS/heap, latency samples, and an optional GC pause sample. A caller must
provide explicit artifact, route, runtime, clock, and resource provenance.

Injected clocks and resource samplers are useful for deterministic tests, but
they never produce a trusted timing claim. `createSoakReceipt` accepts only a
passing report from a dedicated monotonic-clock host with process resource
sampling, no unresolved limitations, and all thresholds enforced. The local
runner is intentionally diagnostic until that host and its independently
authenticated provenance are provisioned:

```sh
npm run sytui:build
node scripts/sytui/r1-06-soak.mjs -- --deterministic
```

The command prints `diagnostic` evidence and refuses `--enforce` without the
dedicated host. It never writes a receipt for an unavailable or undedicated
machine. Use `--output /absolute/path/report.json` to save a bounded report;
the output is mode `0600` and replaced atomically.

P3-08 adds bounded diagnostics without adding terminal ownership. `minimizeScenario`
