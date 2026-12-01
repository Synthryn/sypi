import { isRecord } from "../../../protocol/src/value-guards.ts";

/**
 * What a scheduled or heartbeat run may do when nobody is there to approve: nothing beyond reading,
 * or only what the grants the person listed ahead of time allow. Host-owned: a package or a model
 * can neither read it as a choice nor change it.
 */
export interface UnattendedRuns {
  readonly mode: "read-only" | "pre-approved";
  /** Ids of the profile's own grants (`GrantRecord.id`); only these count in a pre-approved run. */
  readonly grantIds: readonly string[];
}

export const MAX_UNATTENDED_GRANTS = 64;
export const READ_ONLY_RUNS: UnattendedRuns = Object.freeze({
  mode: "read-only",
  grantIds: Object.freeze([]) as readonly string[],
});

export function isUnattendedRuns(value: unknown): value is UnattendedRuns {
  if (!isRecord(value) || Object.keys(value).length !== 2) return false;
  const { mode, grantIds } = value;
  return (
    (mode === "read-only" || mode === "pre-approved") &&
    Array.isArray(grantIds) &&
    grantIds.length <= MAX_UNATTENDED_GRANTS &&
    new Set(grantIds).size === grantIds.length &&
    grantIds.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256)
  );
}

/** The stored setting; absent or damaged means read-only, never more. */
export function unattendedRunsOf(stored: unknown): UnattendedRuns {
  return isUnattendedRuns(stored) ? stored : READ_ONLY_RUNS;
}
