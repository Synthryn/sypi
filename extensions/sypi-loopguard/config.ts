/**
 * sypi-loopguard/config — the loop detector's tunables, read off the active
 * profile's `loopguard` block: absent takes the default silently,
 * present-but-invalid takes the default and fires a one-shot warning. The
 * spend cap (`budgetUsd`) is read separately per call by `readBudgetCap`.
 */
import {
  activeProfile,
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  readProfile,
} from "../../core/profile.ts";

export interface LoopguardConfig {
  /** Recent-call ring size the loop detector remembers. */
  window: number;
  /** Occurrences of one canonical call within the window that trip a block. */
  repeatLimit: number;
}

export const DEFAULT_LOOPGUARD_CONFIG: LoopguardConfig = {
  window: 12,
  repeatLimit: 3,
};

/** Warn sink shape: the message, plus the field it concerns. */
export type BadKeyWarner = (message: string, key: string) => void;

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<LoopguardConfig> = {
  window: coercePositiveInt,
  repeatLimit: coercePositiveInt,
};

/** Fired at most once per session, so a persistently-bad pairing nags once. */
let warnedUnreachable = false;

/** Drop the once-per-session unreachable-pairing warn (tests). */
export function resetLoopguardWarnings(): void {
  warnedUnreachable = false;
}

/**
 * The two fields are coupled, and only their combination can be wrong: the
 * detector counts repeats inside a ring holding at most `window` signatures, so
 * a `repeatLimit` above `window + 1` is never reachable and the guard silently
 * stops blocking anything. Per-field validation cannot see this — each value is
 * individually fine. Clamp to the highest reachable limit and say so: a guard
 * that looks configured and never fires is worse than a corrected one, because
 * nothing otherwise tells the user their protection is off.
 */
function clampReachable(config: LoopguardConfig, onWarn?: BadKeyWarner): LoopguardConfig {
  const highestReachable = config.window + 1;
  if (config.repeatLimit <= highestReachable) return config;
  if (!warnedUnreachable) {
    warnedUnreachable = true;
    onWarn?.(
      `loopguard repeat limit ${config.repeatLimit} exceeds the ${config.window}-call window and could never fire - clamped to ${highestReachable}`,
      "repeatLimit",
    );
  }
  return { window: config.window, repeatLimit: highestReachable };
}

export function readLoopguardConfig(cwd?: string, onWarn?: BadKeyWarner): LoopguardConfig {
  const profile = readProfile(activeProfile(cwd));
  const config = readExtConfig(profile?.loopguard, COERCERS, DEFAULT_LOOPGUARD_CONFIG, {
    scope: "loopguard",
    ...(onWarn !== undefined ? { onBadKey: onWarn } : {}),
  });
  return clampReachable(config, onWarn);
}
