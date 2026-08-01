import { join } from "node:path";
import {
  extensionStateDir,
  readAtomicStateObject,
  updateAtomicStateObject,
} from "@synthryn/sypi-coding-agent/extension-api";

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
  updateAtomicStateObject(tempoCachePath(), () => Object.fromEntries(caps));
}
