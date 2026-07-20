/**
 * jardopi-verify/brief — the incident brief assembled when the discovered gate
 * goes red (T-241).
 *
 * Compact by construction. On a failure the agent gets three things and no more:
 *   • the failing output, tail-capped (the error usually lives at the end);
 *   • a churn SUMMARY of what changed since the last green — `git diff --stat`,
 *     never the raw diff (Jarod: "don't dump the diff, 100s of lines");
 *   • pointers to the changed files, so the agent pulls specifics on demand.
 *
 * The whole brief is clamped to a hard char budget so a huge failure or a huge
 * changeset can never blow the context — the raw diff is never dumped wholesale
 * because it is never fetched in the first place. No LLM, no repo state.
 */

/** Files listed as pointers before the tail collapses into a count. */
const MAX_FILES = 20;
/** Char cap on the failing-output tail. */
const FAILURE_MAX = 1000;
/** Char cap on the `git diff --stat` churn summary. */
const STAT_MAX = 800;
/** Hard ceiling on the whole brief — a belt-and-suspenders clamp over the sections. */
export const BRIEF_MAX = 2400;

/** The inputs a brief is assembled from — all already-bounded, no raw diff among them. */
export interface IncidentBriefInput {
  /** Nonzero exit code of the failing gate run. */
  exitCode: number;
  /** The gate's failure, already rendered compactly (findings or an output tail). */
  failure: string;
  /** Files edited since the last green gate run — the "what changed" pointers. */
  filesSinceGreen: readonly string[];
  /** `git diff --stat` churn for those files, or `""` when git is unavailable. */
  statSummary: string;
}

/** Keep the head of `text`, marking a truncation. */
function clipHead(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}\n…(truncated)`;
}

/** Keep the tail of `text` (where errors land), marking a truncation. */
function clipTail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `…(truncated)\n${trimmed.slice(trimmed.length - max)}`;
}

/**
 * Assemble the incident brief. Pure and deterministic: the churn summary is
 * passed in already reduced to `git diff --stat` form, so this function has no
 * way to emit a raw diff — it only ever trims and joins already-bounded text,
 * then clamps the result to `BRIEF_MAX`.
 */
export function buildIncidentBrief(input: IncidentBriefInput): string {
  const { exitCode, failure, filesSinceGreen, statSummary } = input;
  const lines: string[] = [`incident brief — gate red (exit ${exitCode})`, "failure:"];
  lines.push(clipTail(failure, FAILURE_MAX));

  const stat = statSummary.trim();
  if (stat !== "") {
    // `--stat` already names each file and its churn — it is both summary and pointer.
    lines.push("changed since last green (git diff --stat):");
    lines.push(clipHead(stat, STAT_MAX));
  } else if (filesSinceGreen.length > 0) {
    // No git churn available — fall back to bare file pointers.
    lines.push(`changed since last green (${filesSinceGreen.length} file(s)):`);
    for (const file of filesSinceGreen.slice(0, MAX_FILES)) lines.push(`  ${file}`);
    if (filesSinceGreen.length > MAX_FILES) {
      lines.push(`  …${filesSinceGreen.length - MAX_FILES} more`);
    }
  } else {
    lines.push("changed since last green: no file-level changes tracked");
  }

  lines.push("open the files above for specifics — the full diff is omitted by design");
  return clipHead(lines.join("\n"), BRIEF_MAX);
}
