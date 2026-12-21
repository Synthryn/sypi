import { choiceSetting, type SettingDefinition } from "../registry.ts";

/** Whether SyPi asks before it works in the home folder. "Never ask again" in that question writes `never`. */
export const homeFolderPrompt = choiceSetting({
  id: "startup.homeFolderPrompt",
  default: "ask",
  options: ["ask", "never"],
  scopes: ["global", "live"],
  hot: false,
  description:
    "Starting SyPi in your home folder: ask first whether to work there (ask), or never ask (never). The question offers Yes, No and Never ask again; the last one saves never here.",
  ui: { tab: "Permissions", group: "Starting folder", label: "Ask in the home folder" },
});

export const HOME_FOLDER_SETTINGS: readonly SettingDefinition<unknown>[] = [homeFolderPrompt];
