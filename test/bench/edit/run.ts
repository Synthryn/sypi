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
import { type CaseCaps, describeExhaustion } from "./caps.ts";
import {
  assertCorpusUnchanged,
  type EditCase,
  fingerprintTree,
  loadCorpus,
  materialize,
  CORPUS_DIR,
} from "./corpus.ts";
import { aggregate, type CaseScore, type Metrics, scoreCase } from "./score.ts";

export interface BenchArgs {
  live: boolean;
  model: string;
  json: boolean;
  only: string | undefined;
  caps: CaseCaps;
}

/** The cheap model the plan declares for testing; a fat union is what it fumbles. */
const DEFAULT_MODEL = "openrouter/deepseek/deepseek-v4-flash";

/**
 * Room for a case to work, not room to loop. The worst candidate of the first
 * live run averaged 17.4 calls on the cases it finished, so a working session
 * has well over twice its observed need; the wall cap replaces the 300s
 * per-case outer kill that run needed, now spent per candidate and recorded
 * rather than fatal.
 */
const DEFAULT_MAX_CALLS = 40;
const DEFAULT_MAX_MS = 120_000;

function positiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function argsFromEnv(env: NodeJS.ProcessEnv): BenchArgs {
  return {
    live: env["EDIT_BENCH_LIVE"] === "1",
    model: env["EDIT_BENCH_MODEL"] ?? DEFAULT_MODEL,
    json: env["EDIT_BENCH_JSON"] === "1",
    only: env["EDIT_BENCH_ONLY"],
    caps: {
      maxCalls: positiveInt(env["EDIT_BENCH_MAX_CALLS"], DEFAULT_MAX_CALLS),
      maxMs: positiveInt(env["EDIT_BENCH_CASE_MS"], DEFAULT_MAX_MS),
    },
  };
}

export function candidatesFor(args: BenchArgs): EditCandidate[] {
  const roster = [recordedCandidate()];
  if (!args.live) return roster;
  const shared = { model: args.model, caps: args.caps };
  return [
    ...roster,
    modelCandidate({ ...shared, name: "unified-model", shape: "unified" }),
    modelCandidate({ ...shared, name: "builtin-model", shape: "builtin" }),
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
  /** The bounds this run was made under; numbers under other caps are other numbers. */
  caps: CaseCaps;
}

/**
 * One case, in a throwaway directory that is the only tree the candidate is
 * entitled to touch. The corpus is fingerprinted around the run rather than
 * trusted: a model session reaches the filesystem through its own tools and can
 * address any path it likes, so the copy is the intent and this is the proof.
 */
export async function runCase(
  candidate: EditCandidate,
  editCase: EditCase,
  corpus: { dir: string; before: ReadonlyMap<string, string> },
): Promise<CaseScore | { skip: string }> {
  const support = await candidate.supports(editCase);
  if (!support.ok) return { skip: support.reason };

  const workdir = mkdtempSync(join(tmpdir(), `sypi-edit-bench-${editCase.id}-`));
  try {
    materialize(editCase, workdir);
    const run = await candidate.run(editCase, workdir);
    assertCorpusUnchanged(corpus.before, `${candidate.name}/${editCase.id}`, corpus.dir);
    return scoreCase(editCase, run, workdir);
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}

export async function runBench(
  args: BenchArgs,
  cases = loadCorpus(),
  corpusDir: string = CORPUS_DIR,
): Promise<BenchReport> {
  const selected = args.only === undefined ? cases : cases.filter((c) => c.id === args.only);
  const results: CandidateResult[] = [];
  const skipped: SkippedCase[] = [];
  const corpus = { dir: corpusDir, before: fingerprintTree(corpusDir) };

  for (const candidate of candidatesFor(args)) {
    const scores: CaseScore[] = [];
    for (const editCase of selected) {
      const outcome = await runCase(candidate, editCase, corpus);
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
  return { results, skipped, live: args.live, caps: args.caps };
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
  "exhausted",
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
        String(result.metrics.exhausted),
      ]),
    ),
  ];

  const failures = report.results.flatMap((result) =>
    result.scores
      .filter((score) => !score.success)
      .map((score) => `  ${result.candidate}/${score.id}: ${failureLine(score)}`),
  );
  if (failures.length > 0) lines.push("", "failed:", ...failures);

  // One line per case here and the whole record in the JSON: a rejected call
  // carries its arguments and the stream before it, which no table can hold.
  const rejected = report.results.flatMap((result) =>
    result.scores.flatMap((score) =>
      score.failures.length === 0
        ? []
        : [
            `  ${result.candidate}/${score.id}: ${score.failedCalls}/${score.calls} rejected - ${firstLine(score.failures[0]?.error ?? "")}`,
          ],
    ),
  );
  if (rejected.length > 0) {
    lines.push("", "rejected calls (full detail with EDIT_BENCH_JSON=1):", ...rejected);
  }

  // A capped case is a result, not a gap - it says the candidate could not
  // finish inside a budget a working one has twice over, and names which budget.
  const exhausted = report.results.flatMap((result) =>
    result.scores.flatMap((score) =>
      score.exhausted === undefined
        ? []
        : [
            `  ${result.candidate}/${score.id}: ${describeExhaustion(score.exhausted, report.caps)}`,
          ],
    ),
  );
  if (exhausted.length > 0) lines.push("", "exhausted:", ...exhausted);

  if (report.skipped.length > 0) {
    lines.push(
      "",
      "skipped:",
      ...report.skipped.map((skip) => `  ${skip.candidate}/${skip.case}: ${skip.reason}`),
    );
  }
  if (report.live) {
    // Calls per case is only readable against the cap it ran under.
    lines.push(
      "",
      `caps: ${report.caps.maxCalls} calls and ${Math.round(report.caps.maxMs / 1000)}s per case`,
    );
  } else {
    lines.push(
      "",
      "no model ran: every number above is the recorded solution replayed through the",
      "edit path. kind selection and round-trip counts are unmeasured until EDIT_BENCH_LIVE=1.",
    );
  }
  return lines.join("\n");
}

function firstLine(text: string): string {
  return text.split("\n")[0] ?? "";
}

function failureLine(score: CaseScore): string {
  if (score.missingFiles.length > 0) return `missing ${score.missingFiles.join(", ")}`;
  if (score.unexpectedFiles.length > 0) return `unexpected ${score.unexpectedFiles.join(", ")}`;
  return score.diff ?? "mismatch";
}
