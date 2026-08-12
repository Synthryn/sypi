/**
 * Deterministic, read-only probes behind `/doctor`.
 *
 * Filesystem reads live in `collect.ts` and enter through injected seams. The
 * sibling `probes-*.ts` modules cover auth, environment, network, storage, and
 * native features. This file defines the seam contract, config wrapper, and
 * report aggregation.
 */
import { PROFILE_DOC_SCHEMA } from "@synthryn/sypi-coding-agent/extension-api";
import { probeConfig as buildConfigProbe } from "./render.js";
import { authRows, probeAuth, probeCheapFailures, probeCheapQuery } from "./probes-auth.js";
import {
  probeExtensions,
  probeGate,
  probeProfiles,
  probeRoster,
  probeRuntime,
  probeTerminal,
  readTerminalEnvironment,
} from "./probes-environment.js";
import { mcpRows, probeMcp } from "./probes-mcp.js";
import { probeRtk, probeSandbox } from "./probes-natives.js";
import { probePromptCacheAudit } from "./probes-cache.js";
import { formatBytes, formatDuration, rollup } from "./probes-shared.js";
import {
  probeCodegraph,
  probeScratch,
  CODEGRAPH_STALE_MS,
  SCRATCH_WARN_BYTES,
} from "./probes-storage.js";
export { formatBytes, formatDuration, rollup };
export { authRows, probeAuth, probeCheapFailures, probeCheapQuery };
export {
  probeExtensions,
  probeGate,
  probeProfiles,
  probeRoster,
  probeRuntime,
  probeTerminal,
  readTerminalEnvironment,
};
export { mcpRows, probeMcp };
export { probeRtk, probeSandbox };
export { probePromptCacheAudit };
export { probeCodegraph, probeScratch, CODEGRAPH_STALE_MS, SCRATCH_WARN_BYTES };
const KNOWN_PROFILE_KEYS = new Set([
  ...Object.keys(PROFILE_DOC_SCHEMA.properties),
  "$schema",
  "name",
]);
/** Validate the active profile with the documented top-level key set. */
export function probeConfig(raw, resources) {
  return buildConfigProbe(raw, resources, KNOWN_PROFILE_KEYS);
}
/**
 * Aggregate every probe into one report. The clock is read exactly once (so
 * "expires in / ago" figures share one `now`); ordered most-actionable first.
 */
export function buildReport(seams) {
  const now = seams.now();
  const probes = [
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
