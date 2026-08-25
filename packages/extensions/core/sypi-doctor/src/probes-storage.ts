/**
 * sypi-doctor/probes-storage — storage domain: sypi's own on-disk footprint,
 * the per-session scratch tree's size and the codegraph index snapshot's
 * freshness.
 */
import { formatBytes, formatDuration, type ProbeResult } from "./probes-shared.ts";

export interface ScratchUsage {
  readonly bytes: number;
  /** Number of direct per-session subdirectories under the scratch root. */
  readonly sessions: number;
  /** True when the bounded walk hit its node cap (size is a floor, not exact). */
  readonly truncated: boolean;
}

// ---------------------------------------------------------------------------
// scratch growth
// ---------------------------------------------------------------------------

/** Warn once the scratch tree exceeds this (bytes). TTL-sweep normally keeps it small. */
export const SCRATCH_WARN_BYTES = 512 * 1024 * 1024;

export function probeScratch(scratch: ScratchUsage): ProbeResult {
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

// ---------------------------------------------------------------------------
// codegraph index freshness
// ---------------------------------------------------------------------------

/** The persisted codegraph index, read structurally (never via the extension). */
export interface CodegraphSnapshot {
  /** False when no snapshot file exists yet (never indexed on this box/repo). */
  readonly present: boolean;
  /** Epoch ms the snapshot was built at; 0 when absent. */
  readonly builtAt: number;
  readonly files: number;
  readonly defs: number;
  readonly refs: number;
}

/** Warn once a present snapshot is older than this (age since its last build). */
export const CODEGRAPH_STALE_MS = 24 * 60 * 60 * 1000; // 24h

export function probeCodegraph(snapshot: CodegraphSnapshot, now: number): ProbeResult {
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
