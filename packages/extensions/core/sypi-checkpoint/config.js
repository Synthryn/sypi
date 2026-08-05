export const DEFAULT_CHECKPOINT_CONFIG = {
  listLimit: 20,
  reviewDiffLines: 400,
  execOutputClamp: 500,
};
function positiveInteger(value, fallback) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}
/** Read the host-resolved effective profile; optional packages never read profile files. */
export function readCheckpointConfig(ctx) {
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
