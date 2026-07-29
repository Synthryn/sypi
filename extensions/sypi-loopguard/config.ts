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

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<LoopguardConfig> = {
  window: coercePositiveInt,
  repeatLimit: coercePositiveInt,
};

export function readLoopguardConfig(cwd?: string): LoopguardConfig {
  const profile = readProfile(activeProfile(cwd));
  return readExtConfig(profile?.loopguard, COERCERS, DEFAULT_LOOPGUARD_CONFIG, {
    scope: "loopguard",
  });
}
