/**
 * Scoring, with no human in it.
 *
 * A case passes when the tree a candidate leaves behind matches `expected/`:
 * same files, no extras, and every file equal. Equality has two tiers, and the
 * tier is reported rather than averaged away. `exact` is byte equality after
 * line endings are normalised. `whitespace` is content equality where only
 * whitespace differs - the change is right and the layout is not, which is a
 * real result and not the same result. Anything else is a mismatch.
 *
 * Indentation is not forgiven silently: a `whitespace` pass still carries the
 * mean indent distance of the lines that moved, so a candidate that gets the
 * text right and the indentation wrong is visible in the table.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { EditKind } from "../../../extensions/sypi-edit/schema.ts";
import type { Exhaustion } from "./caps.ts";
import { type EditCase, listFiles } from "./corpus.ts";
import { type CallFailure, MAX_RECORDED_FAILURES } from "./failures.ts";

export type MatchTier = "exact" | "whitespace" | "mismatch";

export interface DiffStats {
  linesChanged: number;
  charsChanged: number;
}

export interface FileScore {
  file: string;
  tier: MatchTier;
  indentDistance: number;
  stats: DiffStats;
}

/** One tool call a candidate made, as it reported it. */
export interface CandidateCall {
  tool: string;
  /** The `kind` of every edit in the call; empty for a call that is not an edit. */
  kinds: EditKind[];
  ok: boolean;
  /** Present exactly when `ok` is false: what was sent, what rejected it, and why. */
  failure?: CallFailure;
}

export interface CandidateRun {
  calls: CandidateCall[];
  /** Anything the candidate wants on the record, e.g. a reroute it was told about. */
  notes: string[];
  durationMs: number;
  /** Set when a per-case cap stopped the candidate before it finished on its own. */
  exhausted?: Exhaustion;
}

export interface CaseScore {
  id: string;
  category: string;
  difficulty: string;
  success: boolean;
  tier: MatchTier;
  missingFiles: string[];
  unexpectedFiles: string[];
  files: FileScore[];
  indentDistance: number;
  stats: DiffStats;
  /** Round-trips: how many tool calls the candidate spent on this case. */
  calls: number;
  editsSent: number;
  kindsUsed: EditKind[];
  /** A kind outside the case's `expectedKinds` was used at least once. */
  wrongKind: boolean;
  failedCalls: number;
  /** The first `MAX_RECORDED_FAILURES` of them in full; `failedCalls` is the total. */
  failures: CallFailure[];
  durationMs: number;
  /** Which cap stopped this case, if one did. A capped case is scored, not lost. */
  exhausted: Exhaustion | undefined;
  notes: string[];
  diff: string | undefined;
}

function normalizeEol(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/** Runs of three or more newlines collapse: extra blank lines are layout, not content. */
function collapseBlankRuns(text: string): string {
  return text.replace(/\n{3,}/g, "\n\n");
}

function stripTrailing(text: string): string {
  return text
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n");
}

function withoutWhitespace(text: string): string {
  return text.replace(/\s+/g, "");
}

function splitLines(text: string): string[] {
  const lines = text.split("\n");
  return lines.at(-1) === "" ? lines.slice(0, -1) : lines;
}

/** Tab counts as two columns, matching how the fixtures are indented. */
function indentOf(line: string): number {
  let width = 0;
  for (const char of line) {
    if (char === " ") width += 1;
    else if (char === "\t") width += 2;
    else break;
  }
  return width;
}

interface DiffChunk {
  kind: "same" | "removed" | "added";
  lines: string[];
}

/**
 * Longest common subsequence over lines. Fixtures are small enough that the
 * quadratic table is cheaper than a dependency, and it pairs removed lines with
 * added ones, which is what the indent distance is measured across.
 */
export function lineDiff(before: readonly string[], after: readonly string[]): DiffChunk[] {
  const rows = before.length;
  const cols = after.length;
  const table: number[][] = Array.from({ length: rows + 1 }, () =>
    Array.from({ length: cols + 1 }, () => 0),
  );
  for (let i = rows - 1; i >= 0; i -= 1) {
    for (let j = cols - 1; j >= 0; j -= 1) {
      const row = table[i] as number[];
      const nextRow = table[i + 1] as number[];
      row[j] =
        before[i] === after[j]
          ? (nextRow[j + 1] as number) + 1
          : Math.max(nextRow[j] as number, row[j + 1] as number);
    }
  }

  const chunks: DiffChunk[] = [];
  const push = (kind: DiffChunk["kind"], line: string): void => {
    const last = chunks.at(-1);
    if (last?.kind === kind) last.lines.push(line);
    else chunks.push({ kind, lines: [line] });
  };

  let i = 0;
  let j = 0;
  while (i < rows && j < cols) {
    if (before[i] === after[j]) {
      push("same", before[i] as string);
      i += 1;
      j += 1;
    } else if ((table[i + 1]?.[j] ?? 0) >= (table[i]?.[j + 1] ?? 0)) {
      push("removed", before[i] as string);
      i += 1;
    } else {
      push("added", after[j] as string);
      j += 1;
    }
  }
  for (; i < rows; i += 1) push("removed", before[i] as string);
  for (; j < cols; j += 1) push("added", after[j] as string);
  return chunks;
}

interface Pairing {
  removed: string[];
  added: string[];
}

/** Adjacent removed/added runs, which is what a changed region looks like. */
function pairings(chunks: readonly DiffChunk[]): Pairing[] {
  const pairs: Pairing[] = [];
  let pending: Pairing | undefined;
  for (const chunk of chunks) {
    if (chunk.kind === "same") {
      if (pending !== undefined) pairs.push(pending);
      pending = undefined;
      continue;
    }
    pending ??= { removed: [], added: [] };
    if (chunk.kind === "removed") pending.removed.push(...chunk.lines);
    else pending.added.push(...chunk.lines);
  }
  if (pending !== undefined) pairs.push(pending);
  return pairs;
}

function indentDistance(chunks: readonly DiffChunk[]): number {
  let total = 0;
  let samples = 0;
  for (const pair of pairings(chunks)) {
    const width = Math.max(pair.removed.length, pair.added.length);
    for (let index = 0; index < width; index += 1) {
      total += Math.abs(indentOf(pair.removed[index] ?? "") - indentOf(pair.added[index] ?? ""));
      samples += 1;
    }
  }
  return samples === 0 ? 0 : Math.round((total / samples) * 100) / 100;
}

function diffStats(chunks: readonly DiffChunk[]): DiffStats {
  let linesChanged = 0;
  let charsChanged = 0;
  for (const chunk of chunks) {
    if (chunk.kind === "same") continue;
    linesChanged += chunk.lines.length;
    for (const line of chunk.lines) charsChanged += line.length;
  }
  return { linesChanged, charsChanged };
}

const DIFF_CONTEXT = 2;
const DIFF_MAX_ROWS = 40;

/** A compact diff for the failure report; a full dump helps nobody read a table. */
export function compactDiff(expected: string, actual: string): string {
  const chunks = lineDiff(splitLines(expected), splitLines(actual));
  const rows: string[] = [];
  chunks.forEach((chunk, index) => {
    if (chunk.kind === "same") {
      const neighbours =
        chunks[index - 1]?.kind !== undefined && chunks[index - 1]?.kind !== "same";
      const following = chunks[index + 1] !== undefined && chunks[index + 1]?.kind !== "same";
      if (neighbours) rows.push(...chunk.lines.slice(0, DIFF_CONTEXT).map((line) => ` ${line}`));
      if (following) rows.push(...chunk.lines.slice(-DIFF_CONTEXT).map((line) => ` ${line}`));
      return;
    }
    const marker = chunk.kind === "removed" ? "-" : "+";
    rows.push(...chunk.lines.map((line) => `${marker}${line}`));
  });
  return rows.length > DIFF_MAX_ROWS
    ? [...rows.slice(0, DIFF_MAX_ROWS), `... ${rows.length - DIFF_MAX_ROWS} more`].join("\n")
    : rows.join("\n");
}

export function compareText(expected: string, actual: string): FileScore {
  const left = normalizeEol(expected);
  const right = normalizeEol(actual);
  const chunks = lineDiff(splitLines(left), splitLines(right));
  const score = {
    indentDistance: indentDistance(chunks),
    stats: diffStats(chunks),
  };
  if (left === right) return { file: "", tier: "exact", ...score };
  const layoutLeft = collapseBlankRuns(stripTrailing(left));
  const layoutRight = collapseBlankRuns(stripTrailing(right));
  if (layoutLeft === layoutRight || withoutWhitespace(left) === withoutWhitespace(right)) {
    return { file: "", tier: "whitespace", ...score };
  }
  return { file: "", tier: "mismatch", ...score };
}

function worstTier(tiers: readonly MatchTier[]): MatchTier {
  if (tiers.includes("mismatch")) return "mismatch";
  return tiers.includes("whitespace") ? "whitespace" : "exact";
}

export interface TreeScore {
  tier: MatchTier;
  missingFiles: string[];
  unexpectedFiles: string[];
  files: FileScore[];
  indentDistance: number;
  stats: DiffStats;
  diff: string | undefined;
}

/**
 * Compare the tree a candidate left against the tree the case expects. An extra
 * file fails the case: a candidate that leaves a `.orig` or a stray copy behind
 * did not make the edit that was asked for.
 */
export function scoreTree(expectedDir: string, actualDir: string): TreeScore {
  const expectedFiles = listFiles(expectedDir);
  const actualFiles = existsSync(actualDir) ? listFiles(actualDir) : [];
  const missingFiles = expectedFiles.filter((file) => !actualFiles.includes(file));
  const unexpectedFiles = actualFiles.filter((file) => !expectedFiles.includes(file));

  const files: FileScore[] = [];
  let diff: string | undefined;
  for (const file of expectedFiles) {
    if (missingFiles.includes(file)) continue;
    const expected = readFileSync(join(expectedDir, file), "utf8");
    const actual = readFileSync(join(actualDir, file), "utf8");
    const score = { ...compareText(expected, actual), file };
    files.push(score);
    if (score.tier === "mismatch" && diff === undefined) {
      diff = `${file}\n${compactDiff(expected, actual)}`;
    }
  }

  const broken = missingFiles.length > 0 || unexpectedFiles.length > 0;
  const tier = broken ? "mismatch" : worstTier(files.map((file) => file.tier));
  const measured = files.filter((file) => file.indentDistance > 0);
  return {
    tier,
    missingFiles,
    unexpectedFiles,
    files,
    indentDistance:
      measured.length === 0
        ? 0
        : Math.round(
            (measured.reduce((sum, file) => sum + file.indentDistance, 0) / measured.length) * 100,
          ) / 100,
    stats: files.reduce<DiffStats>(
      (sum, file) => ({
        linesChanged: sum.linesChanged + file.stats.linesChanged,
        charsChanged: sum.charsChanged + file.stats.charsChanged,
      }),
      { linesChanged: 0, charsChanged: 0 },
    ),
    diff,
  };
}

/**
 * A wrong kind is a kind the case never asked for. It is counted per case rather
 * than per call: one wrong pick that the schema rejects and the model retries is
 * still a model that could not read the union, which is the risk being measured.
 */
export function scoreCase(editCase: EditCase, run: CandidateRun, workdir: string): CaseScore {
  const tree = scoreTree(join(editCase.dir, "expected"), workdir);
  const kindsUsed = [...new Set(run.calls.flatMap((call) => call.kinds))];
  const allowed = new Set<EditKind>(editCase.expectedKinds);
  return {
    id: editCase.id,
    category: editCase.category,
    difficulty: editCase.difficulty,
    success: tree.tier !== "mismatch",
    tier: tree.tier,
    missingFiles: tree.missingFiles,
    unexpectedFiles: tree.unexpectedFiles,
    files: tree.files,
    indentDistance: tree.indentDistance,
    stats: tree.stats,
    calls: run.calls.length,
    editsSent: run.calls.reduce((sum, call) => sum + call.kinds.length, 0),
    kindsUsed,
    wrongKind: kindsUsed.some((kind) => !allowed.has(kind)),
    failedCalls: run.calls.filter((call) => !call.ok).length,
    failures: run.calls
      .flatMap((call) => (call.failure === undefined ? [] : [call.failure]))
      .slice(0, MAX_RECORDED_FAILURES),
    durationMs: run.durationMs,
    exhausted: run.exhausted,
    notes: run.notes,
    diff: tree.diff,
  };
}

export interface Metrics {
  cases: number;
  succeeded: number;
  successRate: number;
  /** The headline risk: a cheap model picking the wrong member of a fat union. */
  wrongKindRate: number;
  exactRate: number;
  /** Round-trips per case - what the one-call-per-batch argument has to beat. */
  meanCalls: number;
  meanEdits: number;
  meanIndentDistance: number;
  failedCallRate: number;
  /** Cases a per-case cap stopped. A run with none is a run every case finished. */
  exhausted: number;
  totalMs: number;
}

function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  return Math.round((values.reduce((sum, value) => sum + value, 0) / values.length) * 100) / 100;
}

function rate(count: number, total: number): number {
  return total === 0 ? 0 : Math.round((count / total) * 1000) / 1000;
}

export function aggregate(scores: readonly CaseScore[]): Metrics {
  const succeeded = scores.filter((score) => score.success).length;
  return {
    cases: scores.length,
    succeeded,
    successRate: rate(succeeded, scores.length),
    wrongKindRate: rate(scores.filter((score) => score.wrongKind).length, scores.length),
    exactRate: rate(scores.filter((score) => score.tier === "exact").length, scores.length),
    meanCalls: mean(scores.map((score) => score.calls)),
    meanEdits: mean(scores.map((score) => score.editsSent)),
    meanIndentDistance: mean(scores.map((score) => score.indentDistance)),
    failedCallRate: rate(
      scores.reduce((sum, score) => sum + score.failedCalls, 0),
      scores.reduce((sum, score) => sum + score.calls, 0),
    ),
    exhausted: scores.filter((score) => score.exhausted !== undefined).length,
    totalMs: Math.round(scores.reduce((sum, score) => sum + score.durationMs, 0)),
  };
}
