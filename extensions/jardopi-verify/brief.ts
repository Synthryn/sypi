/**
 * The incident brief assembled when the discovered gate goes red: the failing
 * output (tail-capped), a `git diff --stat` churn summary (never the raw
 * diff), and pointers to the changed files. Clamped to a hard char budget so
 * a huge failure/changeset can never blow the context. No LLM, no repo state.
 */

/** Files listed as pointers before the tail collapses into a count. */
const MAX_FILES = 20;
const FAILURE_MAX = 1000;
const STAT_MAX = 800;
/** Hard ceiling on the whole brief: a belt-and-suspenders clamp over the sections. */
export const BRIEF_MAX = 2400;

/** The inputs a brief is assembled from: all already-bounded, no raw diff among them. */
export interface IncidentBriefInput {
  exitCode: number;
  /** The gate's failure, already rendered compactly (findings or an output tail). */
  failure: string;
  /** Files edited since the last green gate run: the "what changed" pointers. */
  filesSinceGreen: readonly string[];
  /** `git diff --stat` churn for those files, or `""` when git is unavailable. */
  statSummary: string;
  /** Files already dirty before this session began; informational, never attributed to the agent. */
  preExistingDirty?: readonly string[];
  /** A file-scoped fix hint for auto-fixable failures, or omit for none. */
  remedy?: string;
}

function clipHead(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max)}\n…(truncated)`;
}

function clipTail(text: string, max: number): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `…(truncated)\n${trimmed.slice(trimmed.length - max)}`;
}

/**
 * Assemble the incident brief. Pure and deterministic: the churn summary is
 * passed in already reduced to `git diff --stat` form, so this function has no
 * way to emit a raw diff; it only ever trims and joins already-bounded text,
 * then clamps the result to `BRIEF_MAX`.
 */
export function buildIncidentBrief(input: IncidentBriefInput): string {
  const { exitCode, failure, filesSinceGreen, statSummary } = input;
  const preExisting = input.preExistingDirty ?? [];
  const lines: string[] = [`incident brief — gate red (exit ${exitCode})`, "failure:"];
  lines.push(clipTail(failure, FAILURE_MAX));

  const stat = statSummary.trim();
  if (stat !== "") {
    // `--stat` already names each file and its churn: it is both summary and pointer.
    lines.push("changed since last green (git diff --stat):");
    lines.push(clipHead(stat, STAT_MAX));
  } else if (filesSinceGreen.length > 0) {
    // No git churn available, fall back to bare file pointers.
    lines.push(`changed since last green (${filesSinceGreen.length} file(s)):`);
    for (const file of filesSinceGreen.slice(0, MAX_FILES)) lines.push(`  ${file}`);
    if (filesSinceGreen.length > MAX_FILES) {
      lines.push(`  …${filesSinceGreen.length - MAX_FILES} more`);
    }
  } else {
    lines.push("changed since last green: no file-level changes tracked");
  }

  // Pre-existing dirty files: informational only, never blamed on the agent.
  if (preExisting.length > 0) {
    lines.push(
      `note: ${preExisting.length} file(s) were already modified before this session (not yours):`,
    );
    for (const file of preExisting.slice(0, MAX_FILES)) lines.push(`  ${file}`);
    if (preExisting.length > MAX_FILES) lines.push(`  …${preExisting.length - MAX_FILES} more`);
  }

  lines.push("open the files above for specifics — the full diff is omitted by design");
  if (input.remedy !== undefined && input.remedy !== "") lines.push(input.remedy);
  return clipHead(lines.join("\n"), BRIEF_MAX);
}
