# sypi-doctor

`/doctor` is a read-only health aggregator. One command surfaces the failure classes that otherwise fail silent on a given box: runtime identity/version/cwd/profile/state location, loaded doctor plus installed extension packages, live tool availability and bad roster tool names, provider auth reality and OAuth expiry, whether a cheap background-LLM provider is reachable and the recent failure ring when it was not, the forced rtk proxy's missing-binary degradation, MCP server reachability, profile/state parse health, active-profile config validation, the discovered verification gate, and scratch-directory growth. Every probe is deterministic, bounded, and strictly read-only -- `/doctor` never mutates and never issues an LLM call, so it costs zero standing tokens and only runs when invoked. The report groups healthy facts into compact runtime/capabilities/providers/workspace lines; warnings retain affected-item detail and a next action. Its severity (info/warning/error) follows the worst probe.

## Probes

- `auth` -- per-provider validity and OAuth expiry, read from SyPi's `auth.json`.
- `runtime` -- product identity/version, cwd, active profile, and exact state path.
- `extensions` -- confirms `sypi-doctor` is loaded and counts installed extension packages.
- `roster` -- counts loaded agent definitions, names unknown roster tools/profiles, and reports live host-tool availability.
- `cheap-query` -- which cheapest-first provider (if any) a background capture/dream pass would resolve to right now.
- `cheap-failures` -- the in-process cheapQuery failure ring: why a background pass silently produced nothing.
- `rtk` -- whether the profile's rtk binary resolves on PATH (a pure filesystem probe, no subprocess).
- `mcp` -- each active-profile MCP server classified reachable/missing/remote/disabled/gated/malformed (stdio servers probed by binary presence).
- `profiles` -- state.json and every on-disk profile file parse cleanly (a corrupt file that the runtime masks with last-known-good is named here).
- `config` -- validates the active profile: per-extension **bad values** (e.g. `approval.posture`, `sandbox.mode`, `loopguard.budgetUsd` -- key, problem, and the default it fell to), **dangling references** (a `permissions` ruleset / `theme` / `extensions` gate entry with no on-disk match), and **unknown top-level keys** (an advisory typo hint that never fails the report, since unknown keys are forward-compatible). Reference checks skip a category whose resource set is not enumerable/seeded, so a fresh box is never a false positive. `subagentPreset`/`skills` references are intentionally not checked -- their valid-name universe spans code built-ins and multiple filesystem roots, so a disk-only check would false-positive.
- `sandbox` -- filesystem-sandbox coverage along its real dimensions (platform, tool scope, operation scope, enforce-vs-report-only), never an on/off boolean: a platform with no boundary reports "unavailable", never "on", and a profile asking for a sandbox the platform does not provide warns.
- `gate` -- the verification gate `core/discoverGate` finds for the current directory.
- `scratch` -- total size and session-dir count of the per-session scratch tree (bounded walk).

## Design

- The command UI uses the public coding-agent extension API and `sypi-tui`; the host owns its centered board runtime. It registers no model-facing tool -- a human command adds nothing to the model's surface. It reads `~/.sypi` and the cwd's config; writes nowhere.
- Pure aggregation (`probes.ts`, `buildReport`) is driven through injected `DoctorSeams`; the impure filesystem readers live in `collect.ts` (`realSeams`). This is the seam tests use to drive the report deterministically.

Manifest entry: `packages/extensions/core/sypi-doctor/src/index.ts` (built to `runtime/index.js`).
