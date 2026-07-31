/**
 * The re-read dedup transform. Keeps a session-scoped ledger of
 * `path → content-hash`; a read whose content hashes to what the same path
 * last returned collapses to a ~13-token "unchanged" stub, never flagged
 * lossy (the earlier read is still in context, the file still on disk). The
 * ONE deliberately-stateful transform; the ledger is in-memory only.
 */
import { ToolResultReadCache } from "../../packages/coding-agent/src/core/tool-results.ts";
import type { Transform, TransformResult, TransformState } from "./registry.ts";

const ledger = new ToolResultReadCache();

/** Clear the ledger. For tests: each case starts from a known-empty session. */
export function resetReadLedger(): void {
  ledger.clear();
}

/**
 * Re-read of an unchanged file → a tiny "unchanged" stub; first read (or a
 * changed file) records the new hash and passes through untouched. Keyed on
 * `path` + content-hash, so only genuinely identical content is ever stubbed.
 */
export const readCache: Transform = {
  name: "read-cache",
  match: (state: TransformState): boolean => ledger.matches(state),
  run: (state): TransformResult | undefined => {
    const text = ledger.apply(state);
    return text === undefined ? undefined : { text, lossy: false };
  },
};
