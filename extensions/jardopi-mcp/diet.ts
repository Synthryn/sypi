/**
 * jardopi-mcp/diet — the resource_link diet for oversized MCP results.
 *
 * An MCP `tools/call` can hand back a wall of JSON (a whole issue tree, a page of
 * rows) that costs thousands of tokens to inline. This trims it on the MCP surface:
 * an oversized result is parked as its full original in GLOBAL jardopi state and
 * the model sees a compact reference — a short preview plus a restore marker —
 * instead of the blob. It expands on demand.
 *
 * Reuse, not duplication: rather than ship a second
 * restore tool, the diet writes the original into jardopi-toolresult's on-disk
 * unfold store using its exact stub-id contract (`stateDir("toolresult")/
 * <stubId>.json`, a content-hashed id, the JSON-string stash shape) and emits
 * its `unfold(op:"retrieve", …)` marker. So the model restores a dieted MCP
 * result through the very same `unfold` tool — no new model-facing tool (L2), and
 * no import of a sibling extension (L1): this is a shared ~/.pi file contract, not
 * shared code. The caller gates the diet on that `unfold` tool actually being
 * active, so removing jardopi-toolresult simply turns the diet off (results inline
 * again) rather than leaving a dangling restore marker — L1's "removing one breaks
 * nothing" holds.
 *
 * L3-clean: the stash lives under `~/.pi/agent/jardopi/`, never the user's repo,
 * written through core/state's crash-safe atomic writer.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import { stateDir, writeJsonState } from "../../core/index.ts";

/**
 * The jardopi-toolresult unfold store subdir. Writing here (not a jardopi-mcp-private dir) is
 * deliberate: it is the location jardopi-toolresult's `unfold` tool reads back
 * from, so the diet's restore path is the existing one.
 */
const UNFOLD_STORE = "toolresult";

/** Tokens above which an MCP result is treated as oversized (matches jardopi-toolresult). */
export const OVERSIZED_TOKENS = 1500;

/** Characters of head preview kept inline so the model can judge what to restore. */
const PREVIEW_CHARS = 400;

/**
 * Deterministic ~chars/4 token estimate — the same dependency-free proxy
 * jardopi-toolresult uses (reimplemented locally: L7 forbids importing a sibling's tokenizer).
 */
export function estimateTokens(text: string): number {
  if (text.length === 0) return 0;
  return Math.ceil(text.length / 4);
}

/**
 * Stash `original` into the shared unfold store and return its stub id.
 * The id is `sha256(original)`'s first 48 bits, so an identical original stashed
 * twice collapses to one file — the exact contract `retrieveOriginal` expects.
 */
export function stashForUnfold(original: string): string {
  const stubId = createHash("sha256").update(original).digest("hex").slice(0, 12);
  writeJsonState(join(stateDir(UNFOLD_STORE), `${stubId}.json`), original);
  return stubId;
}

/**
 * The restore marker appended to a dieted result — byte-for-byte jardopi-toolresult's
 * `stubPointer`, so a dieted MCP result reads identically to any other condensed
 * result and restores through the same `unfold` tool.
 */
export function unfoldMarker(stubId: string, note: string): string {
  const detail = note === "" ? "output condensed" : note;
  return (
    `[jardopi: ${detail}. Full original preserved — call ` +
    `unfold(op:"retrieve", id:"${stubId}") to restore it, or re-run with a narrower range.]`
  );
}

/** A short, single-block head preview of an oversized result. */
function previewOf(text: string): string {
  if (text.length <= PREVIEW_CHARS) return text;
  return `${text.slice(0, PREVIEW_CHARS)}…`;
}

/**
 * Diet one MCP result's combined text, or return `undefined` to leave it inline.
 *
 * Declines (returns `undefined`) unless the text is genuinely oversized AND the
 * compact replacement is actually smaller — so the diet is only ever a net token
 * saver, never a rewrite that grows or churns a small result. When it fires it
 * stashes the original for `unfold` and returns `preview + restore marker`.
 *
 * The caller must only invoke this when the `unfold` tool is active (so the
 * restore marker is never a dead end); this function owns the size gate and the
 * stash, not that availability check.
 */
export function dietMcpText(text: string): string | undefined {
  const tokens = estimateTokens(text);
  if (tokens <= OVERSIZED_TOKENS) return undefined;
  const note = `MCP result held back (~${tokens} tokens, ${text.length} chars); showing a preview`;
  const stubId = stashForUnfold(text);
  const replacement = `${previewOf(text)}\n${unfoldMarker(stubId, note)}`;
  if (replacement.length >= text.length) return undefined;
  return replacement;
}
