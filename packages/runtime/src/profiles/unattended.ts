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
  /** Packages (`origin/id`) whose wakes run unattended; a wake from any other stays read-only. Absent means none. */
  readonly packages?: readonly string[];
}

export const MAX_UNATTENDED_GRANTS = 64;
export const READ_ONLY_RUNS: UnattendedRuns = Object.freeze({
  mode: "read-only",
  grantIds: Object.freeze([]),
});

const names = (list: unknown): boolean =>
  Array.isArray(list) &&
  list.length <= MAX_UNATTENDED_GRANTS &&
  new Set(list).size === list.length &&
  list.every((id) => typeof id === "string" && id.length > 0 && id.length <= 256);

export function isUnattendedRuns(value: unknown): value is UnattendedRuns {
  if (!isRecord(value)) return false;
  const { mode, grantIds, packages } = value;
  return (
    Object.keys(value).every((key) => ["mode", "grantIds", "packages"].includes(key)) &&
    (mode === "read-only" || mode === "pre-approved") &&
    names(grantIds) &&
    (packages === undefined || names(packages))
  );
}

/** The name a package goes by in `UnattendedRuns.packages`. */
export const unattendedPackageKey = (origin: string, id: string): string => `${origin}/${id}`;

/** Whether a wake from this package may run unattended under `runs`. */
export const allowsUnattendedPackage = (
  runs: UnattendedRuns,
  origin: string,
  id: string,
): boolean => runs.packages?.includes(unattendedPackageKey(origin, id)) === true;

/** The stored setting; absent or damaged means read-only, never more. */
export function unattendedRunsOf(stored: unknown): UnattendedRuns {
  return isUnattendedRuns(stored) ? stored : READ_ONLY_RUNS;
}
