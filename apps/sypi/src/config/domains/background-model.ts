import { intSetting, type SettingDefinition } from "../registry.ts";

const RESTART = " Read when the runtime starts.";
const knob = { tab: "Runtime", scopes: ["global"], hot: false } as const;

const backgroundModelTokens = intSetting({
  id: "runtime.backgroundModelTokens",
  default: 256,
  min: 0,
  max: 4096,
  description: `Most tokens one background model call from a package may answer with. 0 refuses every such call.${RESTART}`,
  ui: { tab: knob.tab, group: "Package model calls", label: "Background answer limit (tokens)" },
  scopes: knob.scopes,
  hot: knob.hot,
});
const backgroundModelSeconds = intSetting({
  id: "runtime.backgroundModelSeconds",
  default: 20,
  min: 1,
  max: 120,
  description: `Seconds one background model call from a package may take before it is stopped.${RESTART}`,
  ui: { tab: knob.tab, group: "Package model calls", label: "Background call time limit (s)" },
  scopes: knob.scopes,
  hot: knob.hot,
});

export const BACKGROUND_MODEL_SETTINGS = [backgroundModelTokens, backgroundModelSeconds] as const;

/**
 * The background-call fields of the runtime's `--tuning` argument. `offline` is the offline
 * mode setting when this build defines one: with it on, no package reaches a model on its own.
 */
export function backgroundModelTuning(
  get: <T>(definition: SettingDefinition<T>) => T,
  offline?: SettingDefinition,
): Record<string, unknown> {
  return {
    backgroundModelTokens: get(backgroundModelTokens),
    backgroundModelSeconds: get(backgroundModelSeconds),
    ...(offline === undefined ? {} : { backgroundModelOffline: get(offline) === true }),
  };
}
