/**
 * sypi-doctor/probes-storage — storage domain: sypi's own on-disk footprint,
 * the per-session scratch tree's size and the codegraph index snapshot's
 * freshness.
 */
import { formatBytes, formatDuration } from "./probes-shared.js";
// ---------------------------------------------------------------------------
// scratch growth
// ---------------------------------------------------------------------------
/** Warn once the scratch tree exceeds this (bytes). TTL-sweep normally keeps it small. */
export const SCRATCH_WARN_BYTES = 512 * 1024 * 1024;
export function probeScratch(scratch) {
  const over = scratch.bytes > SCRATCH_WARN_BYTES;
  const size = `${scratch.truncated ? ">=" : ""}${formatBytes(scratch.bytes)}`;
  return {
    id: "scratch",
    title: "scratch dir",
    health: over ? "warn" : "ok",
    summary: `${size} across ${scratch.sessions} session dir(s)`,
    detail: over ? ["next: let TTL sweep stale sessions, or clear obsolete scratch dirs"] : [],
  };
}
/** Warn once a present snapshot is older than this (age since its last build). */
export const CODEGRAPH_STALE_MS = 24 * 60 * 60 * 1000; // 24h
export function probeCodegraph(snapshot, now) {
  if (!snapshot.present) {
    return {
      id: "codegraph",
      title: "codegraph index",
      health: "warn",
      summary: "no index built yet",
      detail: ["next: run codegraph once, or enable profile codegraph.autoIndex"],
    };
  }
  const age = now - snapshot.builtAt;
  const stale = age > CODEGRAPH_STALE_MS;
  return {
    id: "codegraph",
    title: "codegraph index",
    health: stale ? "warn" : "ok",
    summary: `${snapshot.defs} symbol(s) across ${snapshot.files} file(s), built ${formatDuration(age)} ago`,
    detail: stale
      ? [
          "next: refresh with codegraph op:status refresh:true, or enable profile codegraph.autoIndex",
        ]
      : [],
  };
}
