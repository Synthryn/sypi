/** Local, host-resolved settings for the optional slop package. */
export const DEFAULT_SLOP_CONFIG = Object.freeze({
  gitTimeoutMs: 5_000,
  maxDirExpansionFiles: 2_000,
});
const warnedKeys = new Set();
function positiveInteger(value) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}
function readPositiveInteger(ctx, settings, key) {
  const fallback = DEFAULT_SLOP_CONFIG[key];
  const value = settings[key];
  if (value === undefined) return fallback;
  const parsed = positiveInteger(value);
  if (parsed !== undefined) return parsed;
  if (!warnedKeys.has(key)) {
    warnedKeys.add(key);
    ctx.ui.notify(`slop setting ${key} must be a positive integer; using default`, "warning");
  }
  return fallback;
}
export function readSlopConfig(ctx) {
  const settings = ctx.readScopedSettings("slop") ?? {};
  return {
    gitTimeoutMs: readPositiveInteger(ctx, settings, "gitTimeoutMs"),
    maxDirExpansionFiles: readPositiveInteger(ctx, settings, "maxDirExpansionFiles"),
  };
}
export function resetSlopConfigWarnings() {
  warnedKeys.clear();
}
