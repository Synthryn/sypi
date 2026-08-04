/**
 * Per-gate-root failure-signature memory. First time a normalized failure is
 * seen under a gate root it gets the full incident brief; every later run
 * with the same signature gets one line instead. Persisted via
 * the extension API’s `appendEntry` and rehydrated on resume. Pure and deterministic.
 */
import { createHash } from "node:crypto";
/** The customType under which each seen signature is persisted to the session. */
export const BASELINE_ENTRY = "sypi.verify.baseline";
// Built from the ESC code point so no control char appears literally (no-control-regex).
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");
/**
 * Normalize failure text so the same underlying failure hashes identically
 * across runs: strip ANSI, drop volatile timing lines, collapse whitespace, lowercase.
 */
export function normalizeFailure(text) {
  const noAnsi = text.replace(ANSI, "");
  const kept = [];
  for (const rawLine of noAnsi.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    if (/^time:\s/i.test(line)) continue;
    if (/\bran all test suites\b/i.test(line)) continue;
    if (/\(\d+(?:\.\d+)?\s*m?s\)\s*$/.test(line)) continue; // trailing "(123 ms)"
    if (/^(?:duration|start at|elapsed)\b/i.test(line)) continue;
    kept.push(line.replace(/\s+/g, " "));
  }
  return kept.join("\n").toLowerCase();
}
/** Stable 16-hex signature of a gate failure's normalized text. */
export function failureSignature(text) {
  return createHash("sha256").update(normalizeFailure(text)).digest("hex").slice(0, 16);
}
/** Cap on the length of the short cause line. */
const CAUSE_MAX = 100;
/** First line that looks like an error, else the first non-empty line, clamped. */
export function shortCause(text) {
  const lines = text.replace(ANSI, "").split("\n");
  const meaningful =
    lines.find((l) => /\b(error|fail|failed|cannot|unexpected|syntaxerror)\b/i.test(l.trim())) ??
    lines.find((l) => l.trim() !== "");
  const cause = (meaningful ?? "gate failed").trim().replace(/\s+/g, " ");
  return cause.length <= CAUSE_MAX ? cause : `${cause.slice(0, CAUSE_MAX)}…`;
}
/** In-memory set of failure signatures already seen per gate root. */
export class BaselineStore {
  byRoot = new Map();
  /** True when `signature` was already recorded under `root`. */
  has(root, signature) {
    return this.byRoot.get(root)?.has(signature) ?? false;
  }
  /** The stored short cause for a seen signature, or `undefined`. */
  cause(root, signature) {
    return this.byRoot.get(root)?.get(signature);
  }
  /** Remember a signature (and its cause) under a gate root. Idempotent. */
  record(root, signature, cause) {
    let sigs = this.byRoot.get(root);
    if (sigs === undefined) {
      sigs = new Map();
      this.byRoot.set(root, sigs);
    }
    if (!sigs.has(signature)) sigs.set(signature, cause);
  }
}
/** Narrow a persisted entry payload to a `BaselineRecord`, or `undefined`. */
function asBaselineRecord(data) {
  if (typeof data !== "object" || data === null) return undefined;
  const { root, signature, cause } = data;
  if (typeof root !== "string" || typeof signature !== "string") return undefined;
  return { root, signature, cause: typeof cause === "string" ? cause : "gate failed" };
}
/** Rebuild a `BaselineStore` from persisted session entries on resume. */
export function hydrateBaseline(store, entries) {
  for (const entry of entries) {
    if (entry.customType !== BASELINE_ENTRY) continue;
    const record = asBaselineRecord(entry.data);
    if (record !== undefined) store.record(record.root, record.signature, record.cause);
  }
}
