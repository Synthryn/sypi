/**
 * Which edit kinds may ship. Reads benchmark results archived outside any
 * repository and enables a kind only when the newest result naming it is green
 * on the model the caller requires; anything else stays disabled, with no
 * enabled-with-a-warning state. A later commit remains covered only when it
 * descends from the measured commit and changes none of {@link MEASURED_EDIT_PATHS};
 * the archived commit is never re-stamped. Never starts a run. Rationale:
 * DESIGN.md §4.
 */
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { sypiHome } from "@synthryn/sypi-coding-agent";
import { EDIT_KINDS, type EditKind } from "./schema.ts";

/** The per-kind numbers a run reports, as the scorer aggregates them. */
const KIND_RESULT = Type.Object(
  {
    cases: Type.Integer({ minimum: 1 }),
    success: Type.Integer({ minimum: 0 }),
    exact: Type.Integer({ minimum: 0 }),
    wrongKind: Type.Integer({ minimum: 0 }),
    failedCalls: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);

/**
 * `commit`, `model` and `date` are required: a result that cannot say what it
 * measured, on what, and when, is the stale result this exists to stop. Unknown
 * top-level keys are allowed so a curated result can carry its own prose.
 */
export const BENCH_RESULT = Type.Object({
  run: Type.String({ minLength: 1 }),
  model: Type.String({ minLength: 1 }),
  commit: Type.String({ pattern: "^[0-9a-f]{7,40}$" }),
  date: Type.String({ pattern: "^[0-9]{4}-[0-9]{2}-[0-9]{2}$" }),
  kinds: Type.Record(Type.String(), KIND_RESULT),
});

export type KindResult = Static<typeof KIND_RESULT>;
export type BenchResult = Static<typeof BENCH_RESULT>;

/** What authorised a kind, so a human can see which measurement decided it. */
export interface Stamp {
  readonly run: string;
  readonly model: string;
  readonly commit: string;
  readonly date: string;
}

/** Why a kind is not shipping. Every one of these means disabled, never warned. */
export type Blocked = "unmeasured" | "not-green" | "other-model" | "stale-commit";

export interface KindEnabled {
  readonly kind: EditKind;
  readonly enabled: true;
  readonly stamp: Stamp;
  readonly measured: KindResult;
}

export interface KindDisabled {
  readonly kind: EditKind;
  readonly enabled: false;
  readonly blocked: Blocked;
  readonly stamp: Stamp | undefined;
  readonly measured: KindResult | undefined;
}

export type KindStatus = KindEnabled | KindDisabled;

/**
 * Git pathspec for code whose behavior the per-kind measurement covers. The
 * domain-wide positive path catches newly added implementation files; gate,
 * tests, and prose cannot affect measured edit behavior and are excluded.
 */
export const MEASURED_EDIT_PATHS = [
  "extensions/sypi-edit",
  ":(exclude)extensions/sypi-edit/enablement.ts",
  ":(exclude)extensions/sypi-edit/test.ts",
  ":(exclude)extensions/sypi-edit/DESIGN.md",
  ":(exclude)extensions/sypi-edit/README.md",
] as const;

export interface ShipPolicy {
  /** The model a result must have been taken on; a result from another is ignored. */
  readonly model: string;
  /** Commit being shipped; an unchanged measured-path descendant remains covered. */
  readonly commit: string;
  /** Repository containing both commits; defaults to the current directory. */
  readonly cwd?: string;
  /** Where results are archived; defaults to {@link resultsDir}. */
  readonly dir?: string;
}

/**
 * Exact commit matches are current. A later commit is current only when it is
 * a descendant and its measured implementation diff is empty. Missing Git,
 * unknown commits, divergent history, and diff errors all fail closed.
 */
export function measurementCommitApplies(
  measuredCommit: string,
  currentCommit: string,
  cwd: string = process.cwd(),
): boolean {
  if (measuredCommit === currentCommit) return true;
  const ancestor = spawnSync(
    "git",
    ["merge-base", "--is-ancestor", measuredCommit, currentCommit],
    { cwd, stdio: "ignore" },
  );
  if (ancestor.error !== undefined || ancestor.status !== 0) return false;
  const unchanged = spawnSync(
    "git",
    ["diff", "--quiet", `${measuredCommit}..${currentCommit}`, "--", ...MEASURED_EDIT_PATHS],
    { cwd, stdio: "ignore" },
  );
  return unchanged.error === undefined && unchanged.status === 0;
}

/** Canonical archive home: a resource collection under the domain's state dir. */
export function resultsDir(): string {
  return join(sypiHome(), "edit", "bench-results");
}

/**
 * Every case correct, and no case reaching for a kind it was never asked for.
 * `exact` and `failedCalls` are reported, not demanded: the scorer already calls
 * a whitespace-only difference a pass, and a retried call still ended correct.
 */
export function isGreen(result: KindResult): boolean {
  return result.success === result.cases && result.wrongKind === 0;
}

/** A count that exceeds the cases it was counted over is a corrupt record. */
function countsAgree(result: KindResult): boolean {
  return (
    result.success <= result.cases && result.exact <= result.cases && result.exact <= result.success
  );
}

function stampOf(result: BenchResult): Stamp {
  return { run: result.run, model: result.model, commit: result.commit, date: result.date };
}

export interface Archive {
  /** Valid results, newest first. Ordering is by recorded date, never by readdir. */
  readonly results: readonly BenchResult[];
  readonly diagnostics: readonly string[];
}

function firstSchemaError(parsed: unknown): string {
  const first = [...Value.Errors(BENCH_RESULT, parsed)][0];
  return first?.message ?? "does not match the recorded-result shape";
}

function loadOne(dir: string, file: string, diagnostics: string[]): BenchResult | undefined {
  const note = (what: string): undefined => {
    diagnostics.push(`edit: benchmark result ${file} ${what} - it authorises nothing until fixed`);
    return undefined;
  };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(join(dir, file), "utf8"));
  } catch (error) {
    return note(`could not be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!Value.Check(BENCH_RESULT, parsed)) return note(`is malformed: ${firstSchemaError(parsed)}`);
  for (const [kind, result] of Object.entries(parsed.kinds)) {
    if (!countsAgree(result)) return note(`reports impossible counts for kind:${kind}`);
  }
  return parsed;
}

/** A missing archive reads as an empty one: nothing measured, so nothing ships. */
export function readArchive(dir: string = resultsDir()): Archive {
  let files: string[];
  try {
    files = readdirSync(dir).filter((file) => file.endsWith(".json"));
  } catch {
    return { results: [], diagnostics: [] };
  }
  const diagnostics: string[] = [];
  const loaded: { result: BenchResult; file: string }[] = [];
  for (const file of files.toSorted()) {
    const result = loadOne(dir, file, diagnostics);
    if (result !== undefined) loaded.push({ result, file });
  }
  // Newest first, and total: date, then run, then file name, all descending, so
  // two results recorded on one day still order the same way on every machine.
  const ordered = loaded.toSorted((a, b) => {
    if (a.result.date !== b.result.date) return a.result.date < b.result.date ? 1 : -1;
    if (a.result.run !== b.result.run) return a.result.run < b.result.run ? 1 : -1;
    return a.file < b.file ? 1 : -1;
  });
  return { results: ordered.map((entry) => entry.result), diagnostics };
}

/**
 * The newest result naming this kind decides it, so a later run supersedes an
 * earlier one and a run covering only some kinds leaves the rest their evidence.
 */
function decideKind(
  kind: EditKind,
  results: readonly BenchResult[],
  policy: ShipPolicy,
): KindStatus {
  for (const result of results) {
    const measured = result.kinds[kind];
    if (measured === undefined) continue;
    const stamp = stampOf(result);
    if (result.model !== policy.model) {
      return { kind, enabled: false, blocked: "other-model", stamp, measured };
    }
    if (!measurementCommitApplies(result.commit, policy.commit, policy.cwd)) {
      return { kind, enabled: false, blocked: "stale-commit", stamp, measured };
    }
    if (!isGreen(measured)) {
      return { kind, enabled: false, blocked: "not-green", stamp, measured };
    }
    return { kind, enabled: true, stamp, measured };
  }
  return { kind, enabled: false, blocked: "unmeasured", stamp: undefined, measured: undefined };
}

export function decideKinds(results: readonly BenchResult[], policy: ShipPolicy): KindStatus[] {
  return EDIT_KINDS.map((kind) => decideKind(kind, results, policy));
}

export interface Enablement {
  readonly statuses: readonly KindStatus[];
  readonly enabled: readonly EditKind[];
  readonly diagnostics: readonly string[];
  readonly dir: string;
}

/** Read the archive and decide what ships. The one call a registration needs. */
export function enablement(policy: ShipPolicy): Enablement {
  const dir = policy.dir ?? resultsDir();
  const archive = readArchive(dir);
  const statuses = decideKinds(archive.results, policy);
  return {
    statuses,
    enabled: statuses.flatMap((status) => (status.enabled ? [status.kind] : [])),
    diagnostics: archive.diagnostics,
    dir,
  };
}

function blockedLine(status: KindDisabled, policy: ShipPolicy): string {
  const stamp = status.stamp;
  const measured = status.measured;
  if (status.blocked === "unmeasured" || stamp === undefined || measured === undefined) {
    return `  ${status.kind} disabled - no archived result measures this kind`;
  }
  if (status.blocked === "other-model") {
    return `  ${status.kind} disabled - measured on ${stamp.model}, not ${policy.model}`;
  }
  if (status.blocked === "stale-commit") {
    return (
      `  ${status.kind} disabled - commit ${policy.commit} is not a descendant of ` +
      `${stamp.commit} with unchanged measured edit paths`
    );
  }
  return (
    `  ${status.kind} disabled - ${measured.success} of ${measured.cases} cases correct, ` +
    `${measured.wrongKind} wrong-kind, ${measured.failedCalls} failed calls in run ${stamp.run}`
  );
}

/**
 * The report: headline and remedy, one line per kind, then any file that could
 * not be read. An empty archive says so rather than printing eight bare rows.
 */
export function enablementLines(state: Enablement, policy: ShipPolicy): string[] {
  const measured = state.statuses.some((status) => status.enabled || status.stamp !== undefined);
  const head = !measured
    ? `edit: no archived benchmark result - every kind stays disabled until one is recorded under ${state.dir}`
    : `edit: ${state.enabled.length} of ${EDIT_KINDS.length} kinds enabled - the rest stay disabled until measured green on ${policy.model}`;
  const rows = state.statuses.map((status) =>
    status.enabled
      ? `  ${status.kind} enabled - ${status.measured.cases} of ${status.measured.cases} cases correct in run ${status.stamp.run} at commit ${status.stamp.commit} on ${status.stamp.date}`
      : blockedLine(status, policy),
  );
  return [head, ...rows, ...state.diagnostics];
}
