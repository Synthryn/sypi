/** Local, host-resolved settings for the optional desktop-notification package. */

export const DEFAULT_CONFIG = Object.freeze({ enabled: true, minSeconds: 30 });

const warnedKeys = new Set();

function warnOnce(ctx, key, expected) {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  ctx.ui.notify(`notify setting ${key} must be ${expected}; using default`, "warning");
}

/** Read only this extension's settings block; profile selection remains host-owned. */
export function readNotifyConfig(ctx) {
  const settings = ctx.readScopedSettings("notify");
  if (settings === undefined) return { ...DEFAULT_CONFIG };

  let enabled = DEFAULT_CONFIG.enabled;
  if (settings.enabled !== undefined) {
    if (typeof settings.enabled === "boolean") enabled = settings.enabled;
    else warnOnce(ctx, "enabled", "a boolean");
  }

  let minSeconds = DEFAULT_CONFIG.minSeconds;
  if (settings.minSeconds !== undefined) {
    if (typeof settings.minSeconds === "number" && Number.isFinite(settings.minSeconds)) {
      minSeconds = settings.minSeconds;
    } else {
      warnOnce(ctx, "minSeconds", "a finite number");
    }
  }

  return { enabled, minSeconds };
}

export function resetNotifyConfigWarnings() {
  warnedKeys.clear();
}
