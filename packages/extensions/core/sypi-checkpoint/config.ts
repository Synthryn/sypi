/**
 * sypi-checkpoint/config — tunables resolved from the active profile. Missing
 * values use opinionated defaults; invalid values warn once and use defaults.
 */
import type { ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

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

function positiveInteger(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Read the host-resolved effective profile; optional packages never read profile files. */
export function readCheckpointConfig(
  ctx: Pick<ExtensionContext, "readScopedSettings">,
): CheckpointConfig {
  const settings = ctx.readScopedSettings("checkpoint");
  return {
    listLimit: positiveInteger(settings?.["listLimit"], DEFAULT_CHECKPOINT_CONFIG.listLimit),
    reviewDiffLines: positiveInteger(
      settings?.["reviewDiffLines"],
      DEFAULT_CHECKPOINT_CONFIG.reviewDiffLines,
    ),
    execOutputClamp: positiveInteger(
      settings?.["execOutputClamp"],
      DEFAULT_CHECKPOINT_CONFIG.execOutputClamp,
    ),
  };
}
