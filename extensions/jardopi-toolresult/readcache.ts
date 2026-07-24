/**
 * jardopi-toolresult/readcache: the re-read dedup transform.
 *
 * A model that re-`read`s a file it already read this session pays the full token
 * cost for content already in context. This transform keeps a session-scoped
 * ledger of `path → content-hash`; when a read's content hashes to what the same
 * path last returned, it collapses to a ~13-token "unchanged" stub. A file that
 * CHANGED hashes differently, so it misses the ledger and re-expands in full (the
 * ledger then records the new hash). The stub is NOT flagged lossy: the earlier
 * read is still in context and the file is still on disk at the named path, so
 * nothing here needs a truncation note or a spill file to stay recoverable.
 *
 * This is the ONE deliberately-stateful transform. It stays cache-safe because
 * each tool_result is condensed exactly once, when it arrives, then frozen into
 * history; the hook never re-condenses a past result, so the ledger's order
 * dependence can't retro-rewrite anything already cached. The ledger is in-memory
 * only (dies with the process = the session); it writes nothing to disk or repo.
 */
import { createHash } from "node:crypto";
import type { Transform, TransformResult, TransformState } from "./registry.ts";

const ledger = new Map<string, string>();

/** Clear the ledger. For tests: each case starts from a known-empty session. */
export function resetReadLedger(): void {
  ledger.clear();
}

function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex").slice(0, 16);
}

/** The read `path` argument, tolerating the `file_path` alias. */
function readPath(input: Readonly<Record<string, unknown>>): string | undefined {
  const path = input["path"] ?? input["file_path"];
  return typeof path === "string" && path !== "" ? path : undefined;
}

/**
 * Re-read of an unchanged file → a tiny "unchanged" stub; first read (or a
 * changed file) records the new hash and passes through untouched. Keyed on
 * `path` + content-hash, so only genuinely identical content is ever stubbed.
 */
export const readCache: Transform = {
  name: "read-cache",
  match: (state: TransformState): boolean =>
    state.toolName === "read" && !state.isError && readPath(state.input) !== undefined,
  run: (state): TransformResult | undefined => {
    const path = readPath(state.input);
    if (path === undefined) return undefined;
    const hash = contentHash(state.text);
    const seen = ledger.get(path);
    if (seen === hash) {
      return {
        text:
          `(read: ${path} unchanged since an earlier read this session - ` +
          `reuse that content, or read a line range for a fresh copy)`,
        lossy: false,
      };
    }
    // First sighting or changed content: remember it, let the full read through.
    ledger.set(path, hash);
    return undefined;
  },
};
