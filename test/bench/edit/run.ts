/**
 * The matrix: every candidate against every case, in a throwaway directory.
 *
 * Options are env vars because the bench runs through vitest, which owns argv -
 * the same reason the cross-harness bench reads `BENCH_*`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { EditCandidate } from "./candidates.ts";
import { modelCandidate, recordedCandidate } from "./candidates.ts";
import { type EditCase, loadCorpus, materialize } from "./corpus.ts";
import { aggregate, type CaseScore, type Metrics, scoreCase } from "./score.ts";

export interface BenchArgs {
  live: boolean;
  model: string;
  json: boolean;
  only: string | undefined;
}

/** The cheap model the plan declares for testing; a fat union is what it fumbles. */
const DEFAULT_MODEL = "openrouter/deepseek/deepseek-v4-flash";

export function argsFromEnv(env: NodeJS.ProcessEnv): BenchArgs {
  return {
    live: env["EDIT_BENCH_LIVE"] === "1",
    model: env["EDIT_BENCH_MODEL"] ?? DEFAULT_MODEL,
    json: env["EDIT_BENCH_JSON"] === "1",
    only: env["EDIT_BENCH_ONLY"],
  };
}

export function candidatesFor(args: BenchArgs): EditCandidate[] {
  const roster = [recordedCandidate()];
  if (!args.live) return roster;
  return [
    ...roster,
    modelCandidate({ name: "unified-model", model: args.model, shape: "unified" }),
    modelCandidate({ name: "builtin-model", model: args.model, shape: "builtin" }),
  ];
}

export interface SkippedCase {
  candidate: string;
  case: string;
  reason: string;
}

export interface CandidateResult {
  candidate: string;
  describes: string;
  scores: CaseScore[];
  metrics: Metrics;
}

export interface BenchReport {
  results: CandidateResult[];
  skipped: SkippedCase[];
  /** Stated in every report: nothing here is a measurement until a model ran. */
  live: boolean;
}

async function runCase(
  candidate: EditCandidate,
  editCase: EditCase,
): Promise<CaseScore | { skip: string }> {
  const support = await candidate.supports(editCase);
  if (!support.ok) return { skip: support.reason };

  const workdir = mkdtempSync(join(tmpdir(), `sypi-edit-bench-${editCase.id}-`));
  try {
    materialize(editCase, workdir);
    const run = await candidate.run(editCase, workdir);
    return scoreCase(editCase, run, workdir);
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

export async function runBench(args: BenchArgs, cases = loadCorpus()): Promise<BenchReport> {
  const selected = args.only === undefined ? cases : cases.filter((c) => c.id === args.only);
  const results: CandidateResult[] = [];
  const skipped: SkippedCase[] = [];

  for (const candidate of candidatesFor(args)) {
    const scores: CaseScore[] = [];
    for (const editCase of selected) {
      const outcome = await runCase(candidate, editCase);
      if ("skip" in outcome) {
        skipped.push({ candidate: candidate.name, case: editCase.id, reason: outcome.skip });
        continue;
      }
      scores.push(outcome);
    }
    results.push({
      candidate: candidate.name,
      describes: candidate.describes,
      scores,
      metrics: aggregate(scores),
    });
  }
  return { results, skipped, live: args.live };
}

function row(cells: readonly string[]): string {
  return `| ${cells.join(" | ")} |`;
}

const HEADER = [
  "candidate",
  "cases",
  "success",
  "exact",
  "wrong kind",
  "calls/case",
  "edits/case",
  "indent",
  "failed calls",
];

export function render(report: BenchReport, json: boolean): string {
  if (json) return JSON.stringify(report, null, 2);

  const lines = [
    row(HEADER),
    row(HEADER.map(() => "---")),
    ...report.results.map((result) =>
      row([
        result.candidate,
        String(result.metrics.cases),
        `${Math.round(result.metrics.successRate * 100)}%`,
        `${Math.round(result.metrics.exactRate * 100)}%`,
        `${Math.round(result.metrics.wrongKindRate * 100)}%`,
        result.metrics.meanCalls.toFixed(2),
        result.metrics.meanEdits.toFixed(2),
        result.metrics.meanIndentDistance.toFixed(2),
        `${Math.round(result.metrics.failedCallRate * 100)}%`,
      ]),
    ),
  ];

  const failures = report.results.flatMap((result) =>
    result.scores
      .filter((score) => !score.success)
      .map((score) => `  ${result.candidate}/${score.id}: ${failureLine(score)}`),
  );
  if (failures.length > 0) lines.push("", "failed:", ...failures);
  if (report.skipped.length > 0) {
    lines.push(
      "",
      "skipped:",
      ...report.skipped.map((skip) => `  ${skip.candidate}/${skip.case}: ${skip.reason}`),
    );
  }
  if (!report.live) {
    lines.push(
      "",
      "no model ran: every number above is the recorded solution replayed through the",
      "edit path. kind selection and round-trip counts are unmeasured until EDIT_BENCH_LIVE=1.",
    );
  }
  return lines.join("\n");
}

function failureLine(score: CaseScore): string {
  if (score.missingFiles.length > 0) return `missing ${score.missingFiles.join(", ")}`;
  if (score.unexpectedFiles.length > 0) return `unexpected ${score.unexpectedFiles.join(", ")}`;
  return score.diff ?? "mismatch";
}
