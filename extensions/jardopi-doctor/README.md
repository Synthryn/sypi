# jardopi-doctor

`/doctor` is a read-only health aggregator (T-238). One command surfaces the failure classes that otherwise fail silent on a given box: provider auth reality and OAuth expiry (T-234), whether a cheap background-LLM provider is reachable (T-198) and the recent failure ring when it was not (T-203), the forced rtk proxy's missing-binary degradation (T-204), MCP server reachability, profile/state parse health (the silent self-heal fragility, T-202/T-161), active-profile config validation (T-278), the discovered verification gate (T-217), and scratch-directory growth. Every probe is deterministic, bounded, and strictly read-only -- `/doctor` never mutates and never issues an LLM call, so it costs zero standing tokens and only runs when invoked. The report is rendered as a glyph-prefixed text block via `ctx.ui.notify`, and its severity (info/warning/error) follows the worst probe.

## Probes

- `auth` -- per-provider validity and OAuth expiry, read from Pi's `auth.json`.
- `cheap-query` -- which cheapest-first provider (if any) a background capture/dream pass would resolve to right now.
- `cheap-failures` -- the in-process cheapQuery failure ring: why a background pass silently produced nothing.
- `rtk` -- whether the profile's rtk binary resolves on PATH (a pure filesystem probe, no subprocess).
- `mcp` -- each active-profile MCP server classified reachable/missing/remote/disabled/gated/malformed (stdio servers probed by binary presence).
- `profiles` -- state.json and every on-disk profile file parse cleanly (a corrupt file that the runtime masks with last-known-good is named here).
- `config` -- validates the active profile (T-278): per-extension **bad values** (e.g. `approval.posture`, `sandbox.mode`, `loopguard.budgetUsd` -- key, problem, and the default it fell to), **dangling references** (a `permissions` ruleset / `theme` / `extensions` gate entry with no on-disk match), and **unknown top-level keys** (an advisory typo hint that never fails the report, since unknown keys are forward-compatible). Reference checks skip a category whose resource set is not enumerable/seeded, so a fresh box is never a false positive. `subagentPreset`/`skills` references are intentionally not checked -- their valid-name universe spans code built-ins and multiple filesystem roots, so a disk-only check would false-positive.
- `gate` -- the verification gate `core/discoverGate` finds for the current directory.
- `scratch` -- total size and session-dir count of the per-session scratch tree (bounded walk).

## Design

- L1: imports only `jardopi-core`. L2: registers no model-facing tool -- a human command adds nothing to the model's surface. L3: reads `~/.pi` and the cwd's config; writes nowhere.
- Pure aggregation (`probes.ts`, `buildReport`) is driven through injected `DoctorSeams`; the impure filesystem readers live in `collect.ts` (`realSeams`). This is the seam tests use to drive the report deterministically.

Manifest entry: `extensions/jardopi-doctor/index.ts`.
