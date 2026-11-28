import { boolSetting, type SettingDefinition } from "../registry.ts";

export const pluginEditorEnabled = boolSetting({
  id: "pluginEditor.enabled",
  default: true,
  description: "Open a file in the editor pane when a package asks to show it (a review's Open).",
  ui: { tab: "Plugins", group: "Editor", label: "Open files for packages" },
});
export const pluginEditorLine = boolSetting({
  id: "pluginEditor.line",
  default: true,
  description: "Put the editor's cursor on the line the package names, when it names one.",
  ui: { tab: "Plugins", group: "Editor", label: "Go to the line" },
});

export const PLUGIN_EDITOR_SETTINGS = [pluginEditorEnabled, pluginEditorLine] as const;

export interface PluginEditorConfig {
  readonly enabled: boolean;
  readonly line: boolean;
}

export function pluginEditorConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PluginEditorConfig {
  return { enabled: get(pluginEditorEnabled), line: get(pluginEditorLine) };
}
