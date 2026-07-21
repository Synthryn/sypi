/**
 * jardopi-toolresult/unfold — the on-demand unfold store.
 *
 * Every lossy condenser is only safe because it is reversible: before a result
 * is shortened, its full original is stashed to GLOBAL jardopi state (via
 * `stateDir`, under `~/.pi/agent/jardopi/toolresult/` — L3-clean, NEVER the user
 * repo) keyed by a content hash. The shortened result carries that stub id in a
 * marker, and the model reverses the condensation with the extension's single
 * `unfold` tool (`op:"retrieve"`). Persistence goes through `core/state`'s
 * crash-safe atomic writer, so a reader never sees a torn stash and a retrieval
 * either returns the whole original or nothing.
 */
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { readJsonState, stateDir, writeJsonState } from "../../core/index.ts";

/** A stashed original is stored as a single JSON string. */
const STASH_SCHEMA = Type.String();

/** Stashes are session-local; don't retain raw (secret-bearing) output forever. */
const STASH_TTL_MS = 24 * 60 * 60 * 1000;
const PRUNE_THROTTLE_MS = 5 * 60 * 1000;
let lastPruneMs = 0;

/** Evict stash files older than the TTL. Throttled so a stash-heavy session
 * doesn't re-scan the dir on every write. Best-effort — errors are ignored. */
function pruneStashes(): void {
  const nowMs = Date.now();
  if (nowMs - lastPruneMs < PRUNE_THROTTLE_MS) return;
  lastPruneMs = nowMs;
  const dir = stateDir("toolresult");
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  const cutoff = nowMs - STASH_TTL_MS;
  for (const name of names) {
    if (!name.endsWith(".json")) continue;
    const path = join(dir, name);
    try {
      if (statSync(path).mtimeMs < cutoff) unlinkSync(path);
    } catch {
      // vanished / unreadable — skip
    }
  }
}

/** A stub id is exactly 12 lowercase hex chars (first 48 bits of a sha256). */
const STUB_ID = /^[0-9a-f]{12}$/;

/** A stash: the id embedded in the marker and the on-disk path it lives at. */
export interface Stash {
  readonly stubId: string;
  readonly path: string;
}

/** Absolute path of a stash file. `stateDir` creates the parent on demand. */
function stashPath(stubId: string): string {
  return join(stateDir("toolresult"), `${stubId}.json`);
}

/**
 * Write `original` to the unfold store and return its stub id + path. The id is a
 * content hash, so an identical original stashed twice collapses to one file
 * (idempotent, self-deduping) rather than accumulating copies.
 */
export function stashOriginal(original: string): Stash {
  pruneStashes();
  const stubId = createHash("sha256").update(original).digest("hex").slice(0, 12);
  const path = stashPath(stubId);
  writeJsonState(path, original);
  return { stubId, path };
}

/**
 * Fetch a stashed original by stub id, or `undefined` if none is stored (or the
 * id is malformed — the shape check also fences off any path traversal via a
 * crafted id). A present-but-corrupt stash reads back as `undefined` rather than
 * throwing, so a failed unfold degrades to an honest "not found".
 */
export function retrieveOriginal(stubId: string): string | undefined {
  if (!STUB_ID.test(stubId)) return undefined;
  return readJsonState(stashPath(stubId), STASH_SCHEMA, undefined);
}

/**
 * The one-line marker appended to a condensed result. It names what was dropped
 * and tells the model exactly how to get the full original back — either via the
 * `unfold` tool or by re-running the command with a narrower range.
 */
export function stubPointer(stubId: string, note: string): string {
  const detail = note === "" ? "output condensed" : note;
  return (
    `[jardopi: ${detail}. Full original preserved — call ` +
    `unfold(op:"retrieve", id:"${stubId}") to restore it, or re-run with a narrower range.]`
  );
}

/**
 * The marker for a condensed result whose full original was ALSO indexed for
 * retrieval (T-323). It advertises the search/get/export ops so the model queries
 * the overflow instead of restoring it wholesale. Still embeds the `retrieve`
 * signature so {@link hasUnfoldMarker} recognizes it and the pass stays idempotent.
 */
export function stubPointerIndexed(stubId: string, note: string, lineCount: number): string {
  const detail = note === "" ? "output condensed" : note;
  return (
    `[jardopi: ${detail}. Full output preserved & indexed (${lineCount} lines) — ` +
    `search it with unfold(op:"search", id:"${stubId}", query:"…"); ` +
    `fetch a range with unfold(op:"get", id:"${stubId}", from:1, to:40); ` +
    `restore all with unfold(op:"retrieve", id:"${stubId}"); ` +
    `or write it to a file for offline grep with unfold(op:"export", id:"${stubId}").]`
  );
}

/** A slice of a stashed original: the resolved (clamped) range, total lines, and text. */
export interface LineSlice {
  readonly from: number;
  readonly to: number;
  readonly total: number;
  readonly text: string;
}

/**
 * Return lines `from`..`to` (1-based, inclusive) of the stashed original, clamped
 * into range, or undefined when no original is stored. Reads from the same stash
 * `retrieve` uses, so `get` and search-neighbor context work even when the FTS
 * index is unavailable.
 */
export function sliceLines(stubId: string, from: number, to: number): LineSlice | undefined {
  const original = retrieveOriginal(stubId);
  if (original === undefined) return undefined;
  const lines = original.split("\n");
  const total = lines.length;
  const lo = Math.max(1, Math.min(from, total));
  const hi = Math.max(lo, Math.min(to, total));
  return { from: lo, to: hi, total, text: lines.slice(lo - 1, hi).join("\n") };
}

/**
 * Write the full stashed original to a plain file under the toolresult state dir
 * (never the user repo — L3) and return its absolute path, or undefined when no
 * original is stored. The path is for offline `grep`/`rg` over the whole output.
 */
export function exportOriginal(stubId: string): string | undefined {
  const original = retrieveOriginal(stubId);
  if (original === undefined) return undefined;
  const dir = join(stateDir("toolresult"), "exports");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${stubId}.txt`);
  writeFileSync(path, original);
  return path;
}

/** The distinctive signature `stubPointer` always embeds — the retrieve call. */
const UNFOLD_MARKER = /\bunfold\(op:"retrieve", id:"[0-9a-f]{12}"\)/;

/**
 * Whether `text` already carries a jardopi unfold marker from a prior condensation.
 * The condense pass consults this to refuse re-condensing an already-condensed
 * result: doing so would stash a duplicate original and clobber the existing
 * marker's id when a later pass surfaces the block again. The stash is
 * content-addressed so the original is never lost, but the visible id must stay
 * stable, so a marked block is left exactly as-is. The signature is specific enough
 * that genuine tool output never trips it.
 */
export function hasUnfoldMarker(text: string): boolean {
  return UNFOLD_MARKER.test(text);
}
