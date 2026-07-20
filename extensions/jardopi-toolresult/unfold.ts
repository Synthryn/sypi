/**
 * jardopi-toolresult/unfold — the on-demand unfold store (T-213, KEYSTONE).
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
import { readdirSync, statSync, unlinkSync } from "node:fs";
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

/** The distinctive signature `stubPointer` always embeds — the retrieve call. */
const UNFOLD_MARKER = /\bunfold\(op:"retrieve", id:"[0-9a-f]{12}"\)/;

/**
 * Whether `text` already carries a jardopi unfold marker from a prior condensation.
 * The condense pass consults this to refuse re-condensing an already-condensed
 * result: doing so would stash a duplicate original and clobber the existing
 * marker's id when a later pass surfaces the block again (T-216). The stash is
 * content-addressed so the original is never lost, but the visible id must stay
 * stable, so a marked block is left exactly as-is. The signature is specific enough
 * that genuine tool output never trips it.
 */
export function hasUnfoldMarker(text: string): boolean {
  return UNFOLD_MARKER.test(text);
}
