import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type Direction = "lower" | "higher";
export type Verdict = "keep" | "discard" | "crash" | "checks_failed";

export interface Run {
  readonly n: number;
  readonly segment: number;
  readonly status: Verdict;
  /** The primary metric, or null when the run produced none. */
  readonly metric: number | null;
  readonly description: string;
  /** `name=value` for every other METRIC line. */
  readonly metrics: readonly string[];
  /** `key=value` notes (ASI lines the benchmark printed and the ones the model passed). */
  readonly asi: readonly string[];
  readonly commit: string;
  readonly changed: readonly string[];
  readonly deviations: readonly string[];
  readonly justification: string;
  readonly durationMs: number;
  readonly at: number;
  /** Why a later log marked this run as suspect; flagged runs leave the baseline and best. */
  flagged: string;
}

/** A benchmark run that has not been logged yet. */
export interface Pending {
  readonly n: number;
  readonly metric: number | null;
  readonly metrics: readonly string[];
  readonly asi: readonly string[];
  readonly changed: readonly string[];
  readonly deviations: readonly string[];
  readonly durationMs: number;
  readonly exitCode: number | null;
  readonly timedOut: boolean;
}

export interface Session {
  name: string;
  goal: string;
  command: string;
  metric: string;
  unit: string;
  direction: Direction;
  scopePaths: string[];
  offLimits: string[];
  maxRuns: number;
  branch: string;
  baselineCommit: string;
  segment: number;
  active: boolean;
  /** Untracked files that existed before the session: never staged, never deleted. */
  protectedFiles: string[];
  notes: string;
  ideas: string[];
  runs: Run[];
  pending: Pending | null;
  serial: number;
}

/** One session per workspace, in the package's own data folder. */
export class Store {
  private cache: Session | null | undefined;
  private readonly file: string;

  constructor(dataDirectory: string, workspace: string) {
    mkdirSync(dataDirectory, { recursive: true });
    this.file = join(
      dataDirectory,
      `${createHash("sha256").update(workspace).digest("hex").slice(0, 16)}.json`,
    );
  }

  get(): Session | null {
    if (this.cache !== undefined) return this.cache;
    try {
      this.cache = JSON.parse(readFileSync(this.file, "utf8")) as Session;
    } catch {
      this.cache = null;
    }
    return this.cache;
  }

  save(session: Session): void {
    this.cache = session;
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(session), { mode: 0o600 });
    renameSync(temporary, this.file);
  }
}

export const better = (a: number, b: number, direction: Direction): boolean =>
  direction === "lower" ? a < b : a > b;

const live = (session: Session, segment = session.segment): Run[] =>
  session.runs.filter((run) => run.segment === segment && run.flagged === "");

export interface Standing {
  readonly baseline: number | null;
  readonly best: number | null;
  /** How many times the noise floor the best improvement is, or null with too little data. */
  readonly confidence: number | null;
  readonly runs: number;
}

const median = (values: readonly number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
};

/** Baseline: the segment's first run with a metric. Best: the best kept run. Noise: median absolute deviation. */
export function standing(session: Session, segment = session.segment): Standing {
  const runs = live(session, segment).filter((run) => run.metric !== null);
  const baseline = runs[0]?.metric ?? null;
  const kept = runs.filter((run) => run.status === "keep").map((run) => run.metric as number);
  const best =
    kept.length === 0 ? baseline : kept.reduce((a, b) => (better(b, a, session.direction) ? b : a));
  let confidence: number | null = null;
  if (runs.length >= 3 && baseline !== null && best !== null) {
    const values = runs.map((run) => run.metric as number);
    const centre = median(values);
    const noise = median(values.map((value) => Math.abs(value - centre)));
    if (noise > 0) confidence = Math.abs(best - baseline) / noise;
  }
  return { baseline, best, confidence, runs: live(session, segment).length };
}

/** Change from the baseline in percent, signed so that positive is an improvement. */
export function improvement(
  value: number | null,
  baseline: number | null,
  direction: Direction,
): number | null {
  if (value === null || baseline === null || baseline === 0) return null;
  const change = ((value - baseline) / Math.abs(baseline)) * 100;
  return direction === "lower" ? -change : change;
}

/** A metric as people read it: up to 4 significant decimals, the unit after it. */
export const show = (value: number | null, unit: string): string =>
  value === null ? "-" : `${Number(value.toPrecision(6))}${unit === "" ? "" : ` ${unit}`}`;

/** Whether a path is covered by a scope entry: a folder or file prefix, or a glob with `*`. */
export function covers(pattern: string, path: string): boolean {
  if (pattern.includes("*")) {
    const source = pattern
      .replaceAll(/[.+?^${}()|[\]\\]/gu, "\\$&")
      .replaceAll("**", "\u0000")
      .replaceAll("*", "[^/]*")
      .replaceAll("\u0000", ".*");
    return new RegExp(`^${source}$`, "u").test(path);
  }
  const bare = pattern.replace(/\/+$/u, "");
  return path === bare || path.startsWith(`${bare}/`);
}

/** Changed files that break the session's own rules: outside the scope, or off-limits. */
export function deviationsOf(session: Session, files: readonly string[]): string[] {
  return files.filter(
    (file) =>
      session.offLimits.some((pattern) => covers(pattern, file)) ||
      (session.scopePaths.length > 0 &&
        !session.scopePaths.some((pattern) => covers(pattern, file))),
  );
}
