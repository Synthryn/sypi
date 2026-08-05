export const DEFAULT_NETPEEK_CONFIG = {
  maxEntries: 500,
  listLimit: 50,
  timeoutMs: 10_000,
};
function positiveInteger(value, fallback) {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : fallback;
}
/** Read host-resolved netpeek settings; optional packages never read profile files. */
export function readNetpeekConfig(ctx) {
  const settings = ctx.readScopedSettings("netpeek");
  return {
    maxEntries: positiveInteger(settings?.["maxEntries"], DEFAULT_NETPEEK_CONFIG.maxEntries),
    listLimit: positiveInteger(settings?.["listLimit"], DEFAULT_NETPEEK_CONFIG.listLimit),
    timeoutMs: positiveInteger(settings?.["timeoutMs"], DEFAULT_NETPEEK_CONFIG.timeoutMs),
  };
}
