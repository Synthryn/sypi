import { join } from "node:path";
import {
  extensionStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "../../../extension-api.ts";

function tempoCachePath(): string {
  return join(extensionStateDir("statusline"), "tempo-cache.json");
}

/** Load learned per-model tok/s caps from sypi/tempo-cache.json (best-effort). */
export function loadTempoCache(): Map<string, number> {
  const caps = new Map<string, number>();
  const parsed = readAtomicStateObject(tempoCachePath()) ?? {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) caps.set(key, value);
  }
  return caps;
}

/** Persist learned caps through package-owned atomic state. */
export function saveTempoCache(caps: Map<string, number>): void {
  updateAtomicStateObject(tempoCachePath(), (current) => {
    // Merge onto the value the lock just re-read, not this session's stale
    // snapshot — two sessions save independently, and only merging (rather
    // than overwriting) keeps a concurrent session's learned caps from
    // being clobbered.
    const merged: Record<string, number> = {};
    for (const [key, value] of Object.entries(current ?? {})) {
      if (typeof value === "number" && Number.isFinite(value) && value > 0) merged[key] = value;
    }
    for (const [id, cap] of caps) {
      merged[id] = Math.max(merged[id] ?? 0, cap);
    }
    return merged;
  });
}
