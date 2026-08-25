/**
 * Deterministic, read-only probes behind `/doctor`.
 *
 * Filesystem reads live in `collect.ts` and enter through injected seams. The
 * sibling `probes-*.ts` modules cover auth, environment, network, storage, and
 * native features. This file defines the seam contract, config wrapper, and
 * report aggregation.
 */
import {
  PROFILE_DOC_SCHEMA,
  type AuthMap,
  type CheapProvider,
  type CheapQueryFailure,
  type GateDescriptor,
  type Profile,
  type PromptCacheAuditSummary,
  type SandboxResolution,
  type SandboxSupport,
} from "@synthryn/sypi-coding-agent/extension-api";
import { probeConfig as buildConfigProbe, type ConfigResources } from "./render.ts";
import {
  authRows,
  probeAuth,
  probeCheapFailures,
  probeCheapQuery,
  type AuthRow,
} from "./probes-auth.ts";
import {
  probeExtensions,
  probeGate,
  probeProfiles,
  probeRoster,
  probeRuntime,
  probeTerminal,
  readTerminalEnvironment,
  type RosterSnapshot,
  type RuntimeFacts,
  type TerminalEnvironment,
  type TerminalColorDepth,
} from "./probes-environment.ts";
import { mcpRows, probeMcp, type McpRow, type McpState } from "./probes-mcp.ts";
import { probeRtk, probeSandbox } from "./probes-natives.ts";
import { probePromptCacheAudit } from "./probes-cache.ts";
import {
  formatBytes,
  formatDuration,
  rollup,
  type Health,
  type ProbeResult,
  type StateHealth,
} from "./probes-shared.ts";
import {
  probeCodegraph,
  probeScratch,
  CODEGRAPH_STALE_MS,
  SCRATCH_WARN_BYTES,
  type CodegraphSnapshot,
  type ScratchUsage,
} from "./probes-storage.ts";

export type { ConfigResources };
export type { Health, ProbeResult, StateHealth };
export { formatBytes, formatDuration, rollup };
export { authRows, probeAuth, probeCheapFailures, probeCheapQuery };
export type { AuthRow };
export {
  probeExtensions,
  probeGate,
  probeProfiles,
  probeRoster,
  probeRuntime,
  probeTerminal,
  readTerminalEnvironment,
};
export type { RosterSnapshot, RuntimeFacts, TerminalEnvironment, TerminalColorDepth };
export { mcpRows, probeMcp };
export type { McpRow, McpState };
export { probeRtk, probeSandbox };
export { probePromptCacheAudit };
export { probeCodegraph, probeScratch, CODEGRAPH_STALE_MS, SCRATCH_WARN_BYTES };
export type { CodegraphSnapshot, ScratchUsage };

const KNOWN_PROFILE_KEYS: ReadonlySet<string> = new Set([
  ...Object.keys(PROFILE_DOC_SCHEMA.properties),
  "$schema",
  "name",
]);

export interface DoctorReport {
  /** Epoch ms the report was built at (the seams' single clock read). */
  readonly generatedAt: number;
  /** Worst health across all probes. */
  readonly overall: Health;
  readonly probes: readonly ProbeResult[];
}

/** Validate the active profile with the documented top-level key set. */
export function probeConfig(
  raw: Record<string, unknown> | undefined,
  resources: ConfigResources,
): ProbeResult {
  return buildConfigProbe(raw, resources, KNOWN_PROFILE_KEYS);
}

// ---------------------------------------------------------------------------
// aggregation
// ---------------------------------------------------------------------------

/** Everything `buildReport` needs, injected so the report is deterministic in tests. */
export interface DoctorSeams {
  /** Single clock read for the whole report. */
  now: () => number;
  auth: AuthMap;
  /** Parse health of auth.json, so an unreadable store is not read as an empty one. */
  authHealth: StateHealth;
  catalog: readonly CheapProvider[];
  cheapFailures: readonly CheapQueryFailure[];
  rtkBinary: string;
  binaryExists: (binary: string) => boolean;
  activeProfile: Profile | undefined;
  activeProfileName: string;
  /** Raw parsed JSON of the active profile file (undefined when missing/unparseable), for config validation. */
  activeProfileRaw: Record<string, unknown> | undefined;
  profileNames: readonly string[];
  readProfileByName: (name: string) => Profile | undefined;
  stateHealth: StateHealth;
  gate: GateDescriptor;
  scratch: ScratchUsage;
  /** On-disk resource sets a profile may reference (config validation). */
  configResources: ConfigResources;
  /** The persisted codegraph index snapshot, read structurally. */
  codegraph: CodegraphSnapshot;
  /** Per-platform sandbox coverage claim (core/sandbox is the single source). */
  sandboxSupport: SandboxSupport;
  /** The active profile's resolved `sandbox` field. */
  sandboxConfig: SandboxResolution;
  /** Identity, version, cwd, profile, and state location visible on healthy runs. */
  runtime: RuntimeFacts;
  /** Installed extension package names, or undefined when unreadable. */
  extensionNames: readonly string[] | undefined;
  /** Read-only roster diagnostics plus host live-tool inventory. */
  roster: RosterSnapshot;
  /** Terminal environment hints used to explain missing or degraded colors. */
  terminal: TerminalEnvironment;
  /** Last session-local prompt-cache audit; prompt bytes never cross the seam. */
  promptCacheAudit?: PromptCacheAuditSummary;
}

/**
 * Aggregate every probe into one report. The clock is read exactly once (so
 * "expires in / ago" figures share one `now`); ordered most-actionable first.
 */
export function buildReport(seams: DoctorSeams): DoctorReport {
  const now = seams.now();
  const probes: ProbeResult[] = [
    probeRuntime(seams.runtime),
    probeExtensions(seams.extensionNames),
    probeAuth(seams.auth, now, seams.authHealth),
    probeCheapQuery(seams.auth, now, seams.catalog),
    probeCheapFailures(seams.cheapFailures, now),
    probeRtk(seams.rtkBinary, seams.binaryExists),
    probeMcp(seams.activeProfile, seams.activeProfileName, seams.binaryExists),
    probeRoster(seams.roster),
    probeTerminal(seams.terminal),
    probeProfiles(seams.profileNames, seams.readProfileByName, seams.stateHealth),
    probeConfig(seams.activeProfileRaw, seams.configResources),
    probeSandbox(seams.sandboxSupport, seams.sandboxConfig),
    probeGate(seams.gate),
    probeScratch(seams.scratch),
    probeCodegraph(seams.codegraph, now),
    probePromptCacheAudit(seams.promptCacheAudit),
  ];
  return { generatedAt: now, overall: rollup(probes.map((p) => p.health)), probes };
}
