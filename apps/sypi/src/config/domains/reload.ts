import { boolSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("reload", "Reload", {
  done: [
    "Reloaded text",
    "Reloaded {what}.",
    "Said after /reload; {what} lists what was read again.",
  ],
  failed: [
    "Failed text",
    "Could not reload {what}.",
    "Said after /reload when a part could not be read; {what} lists those parts.",
  ],
});

const reloadAuto = boolSetting({
  id: "reload.auto",
  default: true,
  description:
    "Read rule files, skills, saved prompts and their commands, and the plugin list again as soon as they change on disk or in the runtime. Off, nothing is watched and /reload does it when you ask.",
  ui: { tab: "General", group: "Reload", label: "Reload automatically" },
});

export const RELOAD_SETTINGS = [...labels.list, reloadAuto] as const;

export type ReloadConfig = ReturnType<typeof labels.read> & { readonly auto: boolean };

export function reloadConfig(get: <T>(definition: SettingDefinition<T>) => T): ReloadConfig {
  return { ...labels.read(get), auto: get(reloadAuto) };
}
