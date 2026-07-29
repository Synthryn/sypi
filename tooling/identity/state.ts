/**
 * identity-drift state (L12): one singleton at `<sypi>/identity-drift.json`
 * holding when the check last ran, what it found, and the cadence a scheduled
 * run uses. The recorded observations themselves are not here — they belong to
 * the repository, not to one machine.
 *
 * A check that stops running is the failure mode this file exists to catch, so
 * a stale singleton is reported the same way a never-run one is.
 */
import { join } from "node:path";
import { Type, type Static } from "typebox";
import { readJsonState, writeJsonState } from "../../core/state.ts";
import { sypiHome } from "../../core/paths.ts";

const IDENTITY_STATE_SCHEMA = Type.Object({
  lastCheckedAt: Type.String(),
  driftCount: Type.Number(),
  uncheckedCount: Type.Number(),
  cadenceCron: Type.String(),
});
export type IdentityDriftState = Static<typeof IDENTITY_STATE_SCHEMA>;

/** Weekly, one hour after the upstream review, so the two never contend. */
export const DEFAULT_CADENCE_CRON = "0 10 * * 1";
export const STALENESS_THRESHOLD_DAYS = 10;
const DAY_MS = 86_400_000;

export function identityStatePath(): string {
  return join(sypiHome(), "identity-drift.json");
}

export function readIdentityState(): IdentityDriftState | undefined {
  return readJsonState(identityStatePath(), IDENTITY_STATE_SCHEMA, undefined);
}

export function writeIdentityState(state: IdentityDriftState): void {
  writeJsonState(identityStatePath(), state);
}

export interface StalenessDecision {
  readonly overdue: boolean;
  readonly banner: string | undefined;
}

export function decideStaleness(
  state: IdentityDriftState | undefined,
  now: number,
  thresholdDays: number = STALENESS_THRESHOLD_DAYS,
): StalenessDecision {
  if (state === undefined) {
    return { overdue: true, banner: "identity drift check overdue (never run)" };
  }
  const checkedAt = Date.parse(state.lastCheckedAt);
  if (Number.isNaN(checkedAt)) {
    return { overdue: true, banner: "identity drift check overdue (timestamp unreadable)" };
  }
  const days = Math.floor((now - checkedAt) / DAY_MS);
  if (days <= thresholdDays) return { overdue: false, banner: undefined };
  return { overdue: true, banner: `identity drift check overdue (${days}d ago)` };
}

/**
 * Session-start-shaped runner, mirroring the upstream-review probe: read the
 * singleton, decide, notify on overdue. Not wired to a hook here — a caller's
 * `session_start` handler supplies `notify` and invokes this once per session.
 */
export function runStalenessProbe(
  notify: (message: string, level: "warning") => void,
  now: number = Date.now(),
  readState: () => IdentityDriftState | undefined = readIdentityState,
): StalenessDecision {
  const decision = decideStaleness(readState(), now);
  if (decision.overdue && decision.banner !== undefined) notify(decision.banner, "warning");
  return decision;
}
