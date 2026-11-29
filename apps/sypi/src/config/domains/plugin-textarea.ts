import { choiceSetting, intSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const group = "Package text areas";
const labels = labelSettings("pluginViews", "Plugins", group, {
  textAreaHint: [
    "Text area hint",
    "Buttons see this text · {key} sends",
    "Shown under a package's multi-line text field; {key} is the key that sends it on its own (a button beside the field sends it too). Empty hides the hint.",
  ],
});

export const pluginViewsSubmitKey = choiceSetting({
  id: "pluginViews.submitKey",
  default: "ctrl+enter",
  options: ["ctrl+enter", "alt+enter", "shift+enter", "ctrl+s", "never"] as const,
  description:
    "The key that sends a package's multi-line text field (Enter always starts a new line); The Enter chords need a terminal that reports modified Enter (Kitty, Ghostty, WezTerm); Ctrl+S works in every terminal. Never leaves only the Apply button.",
  ui: { tab: "Plugins", group, label: "Send text area with" },
});
export const pluginViewsTextAreaMaxRows = intSetting({
  id: "pluginViews.textAreaMaxRows",
  default: 12,
  min: 2,
  max: 16,
  description: "Most lines a package's multi-line text field shows at once; longer text scrolls.",
  ui: { tab: "Plugins", group, label: "Text area lines" },
});

export const PLUGIN_TEXTAREA_SETTINGS = [
  ...labels.list,
  pluginViewsSubmitKey,
  pluginViewsTextAreaMaxRows,
] as const;

export interface PluginTextAreaConfig {
  readonly textAreaHint: string;
  readonly submitKey: "ctrl+enter" | "alt+enter" | "shift+enter" | "ctrl+s" | "never";
  readonly textAreaMaxRows: number;
}

export function pluginTextAreaConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PluginTextAreaConfig {
  return {
    ...labels.read(get),
    submitKey: get(pluginViewsSubmitKey),
    textAreaMaxRows: get(pluginViewsTextAreaMaxRows),
  };
}
