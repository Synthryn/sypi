/**
 * sypi-goal/config — the domain's tunables, read off the active profile's
 * `goal` block: absent takes the default silently, present-but-invalid takes
 * the default and fires a one-shot warning.
 */
import {
  activeProfile,
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  readProfile,
} from "../../core/profile.ts";

/**
 * Dual backstop so a never-cleared goal cannot loop forever: the continuation
 * loop stops at whichever trips first.
 */
export interface GoalConfig {
  /** Continuations before the loop stops re-engaging. */
  maxContinuations: number;
  /** Output tokens spent since goal-write before the loop stops. */
  maxOutputTokens: number;
}

export const DEFAULT_GOAL_CONFIG: GoalConfig = {
  maxContinuations: 50,
  maxOutputTokens: 400_000,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<GoalConfig> = {
  maxContinuations: coercePositiveInt,
  maxOutputTokens: coercePositiveInt,
};

export function readGoalConfig(cwd: string): GoalConfig {
  const profile = readProfile(activeProfile(cwd));
  return readExtConfig(profile?.goal, COERCERS, DEFAULT_GOAL_CONFIG, { scope: "goal" });
}
