import { join } from "node:path";
import { Type } from "typebox";
import { readJsonState, stateDir, writeJsonState } from "./statusline-core.ts";

function tempoCachePath(): string {
  return join(stateDir("."), "tempo-cache.json");
}

const TEMPO_CACHE_SCHEMA = Type.Record(Type.String(), Type.Unknown());

/** Load learned per-model tok/s caps from sypi/tempo-cache.json (best-effort). */
export function loadTempoCache(): Map<string, number> {
  const caps = new Map<string, number>();
  const parsed = readJsonState(tempoCachePath(), TEMPO_CACHE_SCHEMA, {});
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) caps.set(key, value);
  }
  return caps;
}

/** Persist learned caps atomically (temp + rename under a lock), best-effort. */
export function saveTempoCache(caps: Map<string, number>): void {
  try {
    writeJsonState(tempoCachePath(), Object.fromEntries(caps));
  } catch {
    // a cache write failure must never break the HUD
  }
}
