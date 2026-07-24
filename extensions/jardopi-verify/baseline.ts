/**
 * jardopi-verify/baseline: per-gate-root failure-signature memory (T-384).
 *
 * The problem: a repo whose gate is red BEFORE the agent's first edit (a
 * pre-existing crash) had its full ~1.5k-token incident brief re-injected on
 * every edit, because nothing tracked that the failure was unchanged. This
 * module gives the extension a baseline: the first time a given normalized
 * failure is seen (per gate root) it is a NEW signature and earns the full
 * brief; every later run with the SAME signature earns one line
 * (`gate still red - pre-existing (<cause>), unchanged`) and never the brief.
 *
 * The store is persisted per session via `pi.appendEntry`, keyed by gate root,
 * and rehydrated on resume, so a resumed session keeps its baseline. Pure and
 * deterministic: no LLM, no clock.
 */
import { createHash } from "node:crypto";

/** The customType under which each seen signature is persisted to the session. */
export const BASELINE_ENTRY = "jardopi.verify.baseline";

/**
 * ANSI SGR escape matcher, built from the ESC code point so no control
 * character appears literally in source (keeps the `no-control-regex` lint
 * happy without a suppression).
 */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, "g");

/** One persisted baseline record: a signature seen red under a gate root. */
export interface BaselineRecord {
  /** Absolute gate-root path the failure was observed under. */
  root: string;
  /** Stable hash of the normalized failure output. */
  signature: string;
  /** Short human cause, for the one-line pre-existing note. */
  cause: string;
}

/**
 * Normalize gate-failure text so the same underlying failure hashes identically
 * across runs: strip ANSI, drop volatile timing/summary lines, collapse inner
 * whitespace, and lowercase. Deliberately conservative: it removes only noise
 * that varies run-to-run, so a genuinely different failure still changes the hash.
 */
export function normalizeFailure(text: string): string {
  const noAnsi = text.replace(ANSI, "");
  const kept: string[] = [];
  for (const rawLine of noAnsi.split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    // Volatile summary/timing lines that change between otherwise-identical runs.
    if (/^time:\s/i.test(line)) continue;
    if (/\bran all test suites\b/i.test(line)) continue;
    if (/\(\d+(?:\.\d+)?\s*m?s\)\s*$/.test(line)) continue; // trailing "(123 ms)"
    if (/^(?:duration|start at|elapsed)\b/i.test(line)) continue;
    kept.push(line.replace(/\s+/g, " "));
  }
  return kept.join("\n").toLowerCase();
}

/** Stable 16-hex signature of a gate failure's normalized text. */
export function failureSignature(text: string): string {
  return createHash("sha256").update(normalizeFailure(text)).digest("hex").slice(0, 16);
}

/** Cap on the length of the short cause line. */
const CAUSE_MAX = 100;

/**
 * Extract a short human cause from failure text: the first line that looks like
 * an error/failure, else the first non-empty line, clamped. Used only for the
 * one-line pre-existing note, never for the signature.
 */
export function shortCause(text: string): string {
  const lines = text.replace(ANSI, "").split("\n");
  const meaningful =
    lines.find((l) => /\b(error|fail|failed|cannot|unexpected|syntaxerror)\b/i.test(l.trim())) ??
    lines.find((l) => l.trim() !== "");
  const cause = (meaningful ?? "gate failed").trim().replace(/\s+/g, " ");
  return cause.length <= CAUSE_MAX ? cause : `${cause.slice(0, CAUSE_MAX)}…`;
}

/**
 * In-memory set of failure signatures already seen per gate root. `record`
 * remembers a signature and its cause; `has` answers whether it was seen before
 * (so the caller can emit the one-line note instead of the full brief).
 */
export class BaselineStore {
  private readonly byRoot = new Map<string, Map<string, string>>();

  /** True when `signature` was already recorded under `root`. */
  has(root: string, signature: string): boolean {
    return this.byRoot.get(root)?.has(signature) ?? false;
  }

  /** The stored short cause for a seen signature, or `undefined`. */
  cause(root: string, signature: string): string | undefined {
    return this.byRoot.get(root)?.get(signature);
  }

  /** Remember a signature (and its cause) under a gate root. Idempotent. */
  record(root: string, signature: string, cause: string): void {
    let sigs = this.byRoot.get(root);
    if (sigs === undefined) {
      sigs = new Map<string, string>();
      this.byRoot.set(root, sigs);
    }
    if (!sigs.has(signature)) sigs.set(signature, cause);
  }
}

/** Narrow a persisted entry payload to a `BaselineRecord`, or `undefined`. */
function asBaselineRecord(data: unknown): BaselineRecord | undefined {
  if (typeof data !== "object" || data === null) return undefined;
  const { root, signature, cause } = data as Record<string, unknown>;
  if (typeof root !== "string" || typeof signature !== "string") return undefined;
  return { root, signature, cause: typeof cause === "string" ? cause : "gate failed" };
}

/**
 * Rebuild a `BaselineStore` from persisted session entries so a resumed session
 * keeps its pre-existing-failure memory. Entries of any other customType are
 * ignored; a malformed baseline entry is skipped, never fatal.
 */
export function hydrateBaseline(
  store: BaselineStore,
  entries: ReadonlyArray<{ customType: string; data: unknown }>,
): void {
  for (const entry of entries) {
    if (entry.customType !== BASELINE_ENTRY) continue;
    const record = asBaselineRecord(entry.data);
    if (record !== undefined) store.record(record.root, record.signature, record.cause);
  }
}
