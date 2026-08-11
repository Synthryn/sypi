/**
 * Tunables resolved from the active profile. Missing or invalid values use the
 * defaults. Invalid values produce one warning.
 */
import type { ExtensionContext } from "@synthryn/sypi-coding-agent/extension-api";

export interface CheckpointConfig {
  listLimit: number;
  execOutputClamp: number;
}

export const DEFAULT_CHECKPOINT_CONFIG: CheckpointConfig = {
  listLimit: 20,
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
    execOutputClamp: positiveInteger(
      settings?.["execOutputClamp"],
      DEFAULT_CHECKPOINT_CONFIG.execOutputClamp,
    ),
  };
}
