# sypi-doctor

`/doctor` is a read-only health aggregator. It reports runtime identity, the
active profile and state path, loaded extensions, tool availability, roster
names, provider authentication, OAuth expiry, cheap-provider reachability,
rtk availability, MCP reachability, profile and state parse health, profile
configuration, prompt-cache stability, the verification gate, and
scratch-directory growth.

Every probe is deterministic, bounded, and read-only. `/doctor` does not mutate
state or issue an LLM call. Healthy facts use compact runtime, capability,
provider, and workspace lines. Warnings retain the affected item and a next
action. Severity (`info`, `warning`, or `error`) follows the worst probe.

## Probes

- `auth` -- per-provider validity and OAuth expiry from `auth.json`.
- `runtime` -- product identity and version, cwd, active profile, and state path.
- `terminal` -- reports `NO_COLOR`, TTY state, Kitty detection, effective color
  depth, and the exact relaunch hint when the environment suppresses colors.
- `extensions` -- confirms that `sypi-doctor` is loaded and counts installed packages.
- `roster` -- counts agent definitions, reports unknown roster tools and profiles,
  and reports live host-tool availability.
- `cheap-query` -- identifies the cheapest-first provider for a background pass.
- `cheap-failures` -- reports the in-process `cheapQuery` failure ring.
- `rtk` -- checks whether the profile's rtk binary resolves on PATH without a
  subprocess.
- `mcp` -- classifies each active-profile server as reachable, missing, remote,
  disabled, gated, or malformed. Stdio servers use binary presence checks.
- `profiles` -- checks `state.json` and every on-disk profile file. A corrupt
  file masked by the runtime's last-known-good state is reported.
- `config` -- validates the active profile's values, references, and top-level
  keys. Bad values include `approval.posture`, `sandbox.mode`, and
  `loopguard.budgetUsd`; each result names the key, problem, and fallback.
  Dangling references identify a `permissions` ruleset, `theme`, or
  `extensions` gate entry with no on-disk match. Unknown top-level keys produce
  an advisory typo hint and do not fail the report. A category is skipped when
  its resource set is not enumerable or seeded. `subagentPreset` and `skills`
  references are not checked because valid names come from built-ins and
  multiple filesystem roots.
- `sandbox` -- reports filesystem-sandbox coverage by platform, tool scope,
  operation scope, and enforce-vs-report-only mode. A platform without a
  boundary reports `unavailable`. A profile requesting unsupported coverage
  produces a warning.
- `gate` -- reports the verification gate found by `core/discoverGate`.
- `scratch` -- reports the size and session-directory count of the bounded
  per-session scratch walk.
- `prompt-cache-audit` -- reports the last session-local audit's causes and
  explains how changing prompt bytes reduce prefix-cache reuse. It never
  exposes matched prompt values.

## Design

- The command UI uses the public coding-agent extension API and `sypi-tui`; the
  host owns the centered board runtime. The extension registers no model-facing
  tool. It reads `~/.sypi` and the cwd configuration and writes nowhere.
- Pure aggregation (`probes.ts`, `buildReport`) uses injected `DoctorSeams`.
  Filesystem readers live in `collect.ts` (`realSeams`). Tests use this seam to
  drive the report deterministically.

Manifest entry: `packages/extensions/core/sypi-doctor/src/index.ts` (built to `runtime/index.js`).
