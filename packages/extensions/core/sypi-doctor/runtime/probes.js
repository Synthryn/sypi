/**
 * sypi-doctor/probes — deterministic, read-only health probes behind
 * `/doctor`, aggregated by the pure `buildReport`. Impure filesystem reads
 * live in `collect.ts`, injected as seams, so every probe here is pure.
 *
 * The probes themselves live in sibling `probes-*.ts` modules split by what
 * they inspect (auth/credentials, environment/runtime, network, storage,
 * natives); this file re-exports their public surface, adds the tiny
 * config-validation wrapper, and owns the seam contract and aggregation.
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
export { probeExtensions, probeGate, probeProfiles, probeRoster, probeRuntime };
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
