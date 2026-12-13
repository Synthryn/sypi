import { boolSetting, type SettingDefinition } from "../registry.ts";

export const headlessHostTools = boolSetting({
  id: "headless.hostTools",
  default: false,
  description:
    "Let the program driving `sypi --mode ndjson` offer tools of its own with `set_host_tools`. The model's calls to them go to that program, and each still asks for approval.",
  ui: { tab: "Chat", group: "Headless", label: "Host tools over ndjson" },
});

export const HEADLESS_SETTINGS: readonly SettingDefinition[] = [headlessHostTools];

export interface HeadlessConfig {
  readonly hostTools: boolean;
}

export const headlessConfig = (
  get: <T>(definition: SettingDefinition<T>) => T,
): HeadlessConfig => ({ hostTools: get(headlessHostTools) });
