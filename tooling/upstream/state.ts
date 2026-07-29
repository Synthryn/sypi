/**
 * upstream-watch state (L12): one singleton pointer at
 * `<sypi>/upstream-watch.json` (last-reviewed version + re-derived slug),
 * and one resource-collection file per version at
 * `<sypi>/upstream-watch/<version>.json` holding that version's decision
 * rows. `rationale` is mandatory on every row regardless of `decision` — a
 * `decline` or `defer` writes a row exactly like an `adopt`; nothing is
 * skipped by omission.
 */
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { readJsonState, updateJsonState, writeJsonState } from "../../core/state.ts";
import { stateDir, sypiHome } from "../../core/paths.ts";

const UPSTREAM_STATE_SCHEMA = Type.Object({
  lastReviewedVersion: Type.String(),
  lastReviewedAt: Type.String(),
  sourceRepo: Type.String(),
  cadenceCron: Type.String(),
});
export type UpstreamWatchState = Static<typeof UPSTREAM_STATE_SCHEMA>;

export function upstreamStatePath(): string {
  return join(sypiHome(), "upstream-watch.json");
}

export function readUpstreamState(): UpstreamWatchState | undefined {
  return readJsonState(upstreamStatePath(), UPSTREAM_STATE_SCHEMA, undefined);
}

export function writeUpstreamState(state: UpstreamWatchState): void {
  writeJsonState(upstreamStatePath(), state);
}

const BUCKET_SCHEMA = Type.Union([
  Type.Literal("provider"),
  Type.Literal("oauth"),
  Type.Literal("protocol"),
  Type.Literal("security"),
]);

const DECISION_ROW_SCHEMA = Type.Object({
  version: Type.String(),
  section: Type.String(),
  bucket: BUCKET_SCHEMA,
  summary: Type.String(),
  upstreamRef: Type.Union([Type.String(), Type.Null()]),
  decision: Type.Union([Type.Literal("adopt"), Type.Literal("decline"), Type.Literal("defer")]),
  // Mandatory regardless of `decision` — this is what makes "not adopting
  // something" an artifact instead of silence.
  rationale: Type.String({ minLength: 1 }),
  ticket: Type.Union([Type.String(), Type.Null()]),
  reviewedAt: Type.String(),
});
export type DecisionRow = Static<typeof DECISION_ROW_SCHEMA>;

const DECISION_FILE_SCHEMA = Type.Object({
  version: Type.String(),
  rows: Type.Array(DECISION_ROW_SCHEMA),
  /** One rollup count, never a per-bullet line, per the out-of-scope sweep. */
  outOfScopeCount: Type.Number(),
});
export type DecisionFile = Static<typeof DECISION_FILE_SCHEMA>;

function emptyDecisionFile(version: string): DecisionFile {
  return { version, rows: [], outOfScopeCount: 0 };
}

export function decisionsPath(version: string): string {
  return join(stateDir("upstream-watch"), `${version}.json`);
}

export function readDecisions(version: string): DecisionFile {
  return readJsonState(decisionsPath(version), DECISION_FILE_SCHEMA, emptyDecisionFile(version));
}

/** Identity for "the same triaged bullet" — order-independent, survives a re-run. */
export function rowKey(row: Pick<DecisionRow, "section" | "bucket" | "summary">): string {
  return `${row.section}\u0000${row.bucket}\u0000${row.summary}`;
}

/**
 * Upsert one decision row, keyed on (section, bucket, summary). Throws on a
 * blank rationale — the one guard that keeps a missing decision from ever
 * being recorded as if it were made.
 */
export function recordDecision(row: DecisionRow): DecisionFile {
  if (row.rationale.trim() === "") {
    throw new Error(`upstream-watch: rationale is mandatory (${row.version} / ${row.section})`);
  }
  return updateJsonState(
    decisionsPath(row.version),
    DECISION_FILE_SCHEMA,
    emptyDecisionFile(row.version),
    (current) => {
      const key = rowKey(row);
      const rows = current.rows.filter((existing) => rowKey(existing) !== key);
      rows.push(row);
      return { ...current, rows };
    },
  );
}

export function setOutOfScopeCount(version: string, count: number): DecisionFile {
  return updateJsonState(
    decisionsPath(version),
    DECISION_FILE_SCHEMA,
    emptyDecisionFile(version),
    (current) => ({ ...current, outOfScopeCount: count }),
  );
}
