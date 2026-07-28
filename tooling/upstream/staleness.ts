/**
 * Mechanical backstop for P2: the scheduler's single-runner lock self-heals,
 * but a stopped cron can still go unnoticed for a while. Compare `now` against
 * the singleton's `lastReviewedAt`; overdue past the threshold surfaces one
 * `warning` banner. Unchanged is silent — same cheap-standing-check shape as
 * `sypi-versiondrift`'s host-drift probe.
 */
import { readUpstreamState, type UpstreamWatchState } from "./state.ts";

export const STALENESS_THRESHOLD_DAYS = 10;
const DAY_MS = 86_400_000;

export interface StalenessDecision {
  readonly overdue: boolean;
  readonly banner: string | undefined;
}

export function decideStaleness(
  state: UpstreamWatchState | undefined,
  now: number,
  thresholdDays: number = STALENESS_THRESHOLD_DAYS,
): StalenessDecision {
  if (state === undefined) {
    return { overdue: true, banner: "upstream review overdue (never run)" };
  }
  const reviewedAt = Date.parse(state.lastReviewedAt);
  if (Number.isNaN(reviewedAt)) {
    return {
      overdue: true,
      banner: `upstream review overdue (last: ${state.lastReviewedVersion}, timestamp unreadable)`,
    };
  }
  const days = Math.floor((now - reviewedAt) / DAY_MS);
  if (days <= thresholdDays) return { overdue: false, banner: undefined };
  return {
    overdue: true,
    banner: `upstream review overdue (last: ${state.lastReviewedVersion}, ${days}d ago)`,
  };
}

/**
 * Session-start-shaped runner: read the singleton, decide, notify on overdue.
 * Not wired to any hook by this module — a caller's `session_start` handler
 * supplies `notify` (e.g. `ctx.ui.notify`) and invokes this once per session.
 */
export function runStalenessProbe(
  notify: (message: string, level: "warning") => void,
  now: number = Date.now(),
  readState: () => UpstreamWatchState | undefined = readUpstreamState,
): StalenessDecision {
  const decision = decideStaleness(readState(), now);
  if (decision.overdue && decision.banner !== undefined) notify(decision.banner, "warning");
  return decision;
}
