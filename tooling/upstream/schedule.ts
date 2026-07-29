/**
 * Session-start wiring seam the scheduler extension reads: detect this fork's
 * checkout, describe the weekly-review cron seed (written only when absent,
 * L13), and hand over the staleness probe. The prompt never carries the
 * upstream slug — the cli re-derives it from the vendored manifests each run.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";
import { readUpstreamState } from "./state.ts";

export { runStalenessProbe } from "./staleness.ts";

/** Fallback cadence until a review records one: Monday 09:00 local. */
export const DEFAULT_CADENCE_CRON = "0 9 * * 1";

/**
 * First line of the seeded prompt and the idempotence key: a stored schedule
 * whose prompt starts with this line IS the weekly review, user edits and all.
 */
export const UPSTREAM_REVIEW_MARKER = "upstream-watch: weekly changelog review";

export interface ReviewSeed {
  readonly kind: "cron";
  readonly expr: string;
  readonly prompt: string;
}

/** The checkout root when `cwd` is this fork's working tree, else undefined. */
export function upstreamWatchRoot(cwd: string): string | undefined {
  return existsSync(join(cwd, "tooling", "upstream", "cli.ts")) ? cwd : undefined;
}

/** Cadence from the singleton once a review has recorded one, else the default. */
export function reviewCadenceCron(): string {
  const cron = readUpstreamState()?.cadenceCron.trim();
  return cron === undefined || cron === "" ? DEFAULT_CADENCE_CRON : cron;
}

/** Whether any stored prompt already is the weekly review (marker-prefixed). */
export function hasReviewSchedule(prompts: readonly string[]): boolean {
  return prompts.some((prompt) => prompt.startsWith(UPSTREAM_REVIEW_MARKER));
}

export function weeklyReviewSeed(root: string): ReviewSeed {
  return { kind: "cron", expr: reviewCadenceCron(), prompt: buildReviewPrompt(root) };
}

/**
 * The injected review turn. It may fire in a session whose cwd is elsewhere,
 * so the checkout root is embedded at seed time; every judgment call (the
 * decision and its rationale) stays with the reviewer — the cli refuses a
 * missing rationale rather than inventing one.
 */
export function buildReviewPrompt(root: string): string {
  const cli = "npx tsx tooling/upstream/cli.ts";
  return [
    UPSTREAM_REVIEW_MARKER,
    "",
    `Run the standing upstream review from ${root} (record decisions and open tickets only — no code changes this turn):`,
    `1. \`${cli} fetch\` — lists every release since the last-reviewed version, each in-scope bullet as [bucket/priority], plus one out-of-scope rollup line per version.`,
    `2. Record one decision per listed bullet: \`${cli} record --version <v> --section <s> --bucket <b> --summary "<bullet>" --decision <adopt|decline|defer> --rationale "<one sentence>"\`. A decline or defer takes a rationale exactly like an adopt.`,
    `3. For each adopt, open a ticket with the task tool, tagged upstream-adopt plus the row's bucket, priority high for security/oauth/breaking bullets and normal otherwise, then re-run record with --ticket <id> so the row carries it.`,
    `4. \`${cli} pending --version <v>\` must report nothing pending for every version before you finish.`,
    `5. \`${cli} mark-reviewed --version <newest>\`.`,
  ].join("\n");
}
