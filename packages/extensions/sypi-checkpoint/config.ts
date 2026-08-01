/**
 * sypi-checkpoint/config — tunables resolved from the active profile. Missing
 * values use opinionated defaults; invalid values warn once and use defaults.
 */
import {
  type ConfigCoercer,
  type ConfigCoercers,
  readExtConfig,
  resolveProfile,
} from "../../core/profile.ts";

export interface CheckpointConfig {
  listLimit: number;
  reviewDiffLines: number;
  execOutputClamp: number;
}

export const DEFAULT_CHECKPOINT_CONFIG: CheckpointConfig = {
  listLimit: 20,
  reviewDiffLines: 400,
  execOutputClamp: 500,
};

const coercePositiveInt: ConfigCoercer<number> = (raw) =>
  typeof raw === "number" && Number.isInteger(raw) && raw > 0 ? raw : undefined;

const COERCERS: ConfigCoercers<CheckpointConfig> = {
  listLimit: coercePositiveInt,
  reviewDiffLines: coercePositiveInt,
  execOutputClamp: coercePositiveInt,
};

export function readCheckpointConfig(cwd: string, projectTrusted = false): CheckpointConfig {
  const profile = resolveProfile(cwd, projectTrusted);
  return readExtConfig(profile?.checkpoint, COERCERS, DEFAULT_CHECKPOINT_CONFIG, {
    scope: "checkpoint",
  });
}
