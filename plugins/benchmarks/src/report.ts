import { COLUMNS, COMPARED, comparedRows, plainRows, percent, type Row } from "./compare.ts";
import type { Configuration } from "./config.ts";
import type { Result } from "./parse.ts";

/** What the tools return (and the panel shows): integers and text only. */
export interface Report {
  readonly type: "benchmark";
  readonly ok: boolean;
  readonly summary: string;
  readonly suite: string;
  /** The baseline the run was set against, and the name it was saved under; empty when neither. */
  readonly baseline: string;
  readonly saved: string;
  readonly threshold: number;
  readonly regressions: number;
  readonly improvements: number;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly output: string;
  readonly paths: readonly string[];
}

/** A report for something that did not produce results: the reason is the summary. */
export function failed(why: string, suite: string, extra: Partial<Report> = {}): Report {
  return {
    type: "benchmark",
    ok: false,
    summary: why.slice(0, 600),
    suite,
    baseline: "",
    saved: "",
    threshold: 0,
    regressions: 0,
    improvements: 0,
    exitCode: null,
    durationMs: 0,
    columns: [],
    rows: [],
    output: "",
    paths: [],
    ...extra,
  };
}

export interface Meta {
  readonly suite: string;
  readonly baseline: string;
  readonly saved: string;
  readonly exitCode: number | null;
  readonly durationMs: number;
  readonly output: string;
  readonly paths: readonly string[];
}

/** The table and the summary of a run; `rows` is set when it was compared to a baseline. */
export function report(
  results: readonly Result[],
  rows: readonly Row[] | undefined,
  meta: Meta,
  config: Configuration,
): Report {
  const slower = rows?.filter((row) => row.status === "slower") ?? [];
  const faster = rows?.filter((row) => row.status === "faster") ?? [];
  const body = rows ? comparedRows(rows) : plainRows(results);
  const parts = [`${results.length} benchmark${results.length === 1 ? "" : "s"} (${meta.suite})`];
  if (rows) {
    const named = slower.slice(0, 3).map((row) => `${row.name} ${percent(row.change ?? 0)}`);
    parts.push(
      `against ${meta.baseline} (threshold ${config.thresholdPercent}%): ${slower.length} slower${named.length === 0 ? "" : ` (${named.join(", ")}${slower.length > 3 ? ", ..." : ""})`}, ${faster.length} faster, ${rows.filter((row) => row.status === "same").length} the same`,
    );
  }
  if (meta.saved !== "") parts.push(`saved as baseline ${meta.saved}`);
  return {
    type: "benchmark",
    ok: true,
    summary: parts.join("; ").slice(0, 600),
    suite: meta.suite,
    baseline: meta.baseline,
    saved: meta.saved,
    threshold: config.thresholdPercent,
    regressions: slower.length,
    improvements: faster.length,
    exitCode: meta.exitCode,
    durationMs: meta.durationMs,
    columns: [...(rows ? COMPARED : COLUMNS)],
    rows: body.slice(0, config.maxRows),
    output: meta.output.slice(-config.outputBytes),
    paths: meta.paths,
  };
}
