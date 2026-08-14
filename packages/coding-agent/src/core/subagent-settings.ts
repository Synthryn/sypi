/** User-facing orchestration controls shared by the subagent adapters. */
export interface SubagentSettings {
  readonly maxConcurrent: number;
  readonly shutdownWaitMs: number;
  readonly defaultWorktree: boolean;
  readonly waitTimeoutMs: number;
  readonly monitorRefreshMs: number;
  readonly preserveCancelledWorktrees: boolean;
  readonly activityTailLines: number;
}

export const DEFAULT_SUBAGENT_SETTINGS: SubagentSettings = {
  maxConcurrent: 8,
  shutdownWaitMs: 5_000,
  defaultWorktree: false,
  waitTimeoutMs: 600_000,
  monitorRefreshMs: 500,
  preserveCancelledWorktrees: false,
  activityTailLines: 40,
};

function boundedInteger(
  value: unknown,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.floor(value)));
}

function booleanSetting(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function resolveSubagentSetting<T extends number | boolean>(
  value: T | (() => T) | undefined,
): T | undefined {
  return typeof value === "function" ? value() : value;
}

export function resolveNumber(
  value: number | (() => number) | undefined,
  fallback: number,
  minimum = 1,
): number {
  const resolved = resolveSubagentSetting(value);
  return resolved === undefined || !Number.isFinite(resolved)
    ? fallback
    : Math.max(minimum, Math.floor(resolved));
}

/** Normalize profile data so malformed settings fail closed to safe bounds. */
export function normalizeSubagentSettings(
  input: Readonly<Record<string, unknown>> | undefined,
): SubagentSettings {
  return {
    maxConcurrent: boundedInteger(
      input?.["maxConcurrent"],
      DEFAULT_SUBAGENT_SETTINGS.maxConcurrent,
      1,
      32,
    ),
    shutdownWaitMs: boundedInteger(
      input?.["shutdownWaitMs"],
      DEFAULT_SUBAGENT_SETTINGS.shutdownWaitMs,
      1_000,
      60_000,
    ),
    defaultWorktree: booleanSetting(
      input?.["defaultWorktree"],
      DEFAULT_SUBAGENT_SETTINGS.defaultWorktree,
    ),
    waitTimeoutMs: boundedInteger(
      input?.["waitTimeoutMs"],
      DEFAULT_SUBAGENT_SETTINGS.waitTimeoutMs,
      5_000,
      3_600_000,
    ),
    monitorRefreshMs: boundedInteger(
      input?.["monitorRefreshMs"],
      DEFAULT_SUBAGENT_SETTINGS.monitorRefreshMs,
      100,
      5_000,
    ),
    preserveCancelledWorktrees: booleanSetting(
      input?.["preserveCancelledWorktrees"],
      DEFAULT_SUBAGENT_SETTINGS.preserveCancelledWorktrees,
    ),
    activityTailLines: boundedInteger(
      input?.["activityTailLines"],
      DEFAULT_SUBAGENT_SETTINGS.activityTailLines,
      8,
      200,
    ),
  };
}
