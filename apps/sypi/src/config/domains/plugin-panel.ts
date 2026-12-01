import { boolSetting, intSetting, type SettingDefinition, sensitive } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const group = "Plugin panel";
const labels = labelSettings("pluginViews", "Plugins", group, {
  confirmText: [
    "Confirm label",
    "Sure?",
    "What a destructive package button says after its first tap; a second tap sends it. Leaving the button disarms it.",
  ],
  pageClose: [
    "Package page close button",
    "Close",
    "Label of the button that closes a full-screen page a package added.",
  ],
  pageHints: [
    "Package page key hints",
    "Esc close",
    "Key hints at the bottom of a full-screen page a package added.",
  ],
  pageEmpty: [
    "Package page waiting text",
    "{package} has not published this page yet.",
    "Shown on a package's page until the package publishes its view; {package} is the package's name.",
  ],
});

const pluginViewsMaxRows = intSetting({
  id: "pluginViews.maxRows",
  default: 100,
  min: 3,
  max: 100,
  description:
    "Tallest the plugin panel above the composer grows before it scrolls (rows). The default lets it use the room the window gives it.",
  ui: { tab: "Plugins", group, label: "Panel max height" },
});
const pluginViewsMaxShare = intSetting({
  id: "pluginViews.maxShare",
  default: 50,
  min: 10,
  max: 100,
  description:
    "Tallest the plugin panel grows as a percentage of the window's rows, so the conversation keeps its room on a short window.",
  ui: { tab: "Plugins", group, label: "Panel max height (% of window)" },
});
const pluginViewsMaxSharePhone = intSetting({
  id: "pluginViews.maxSharePhone",
  default: 40,
  min: 10,
  max: 100,
  description:
    "Tallest the plugin panel grows, as a percentage of the window's rows, on a narrow window (a phone), where the composer and keyboard already take much of the screen.",
  ui: { tab: "Plugins", group, label: "Panel max height on a phone (%)" },
});
const pluginViewsFocusShare = intSetting({
  id: "pluginViews.focusShare",
  default: 75,
  min: 10,
  max: 100,
  description:
    "Tallest the plugin panel grows, as a percentage of the window's rows, while the keyboard is inside it: a form needs room to be filled in.",
  ui: { tab: "Plugins", group, label: "Focused panel max height (% of window)" },
});
const pluginViewsFocusSharePhone = intSetting({
  id: "pluginViews.focusSharePhone",
  default: 70,
  min: 10,
  max: 100,
  description:
    "Tallest the plugin panel grows, as a percentage of the window's rows, while the keyboard is inside it on a narrow window (a phone).",
  ui: { tab: "Plugins", group, label: "Focused panel max height on a phone (%)" },
});
const pluginViewsHomeShare = intSetting({
  id: "pluginViews.homeShare",
  default: 80,
  min: 10,
  max: 100,
  description:
    "Tallest the plugin panel grows, as a percentage of the window's rows, on the empty home screen, where no conversation needs the room. The larger of this and the panel's other shares applies.",
  ui: { tab: "Plugins", group, label: "Panel max height on the home screen (%)" },
});
const pluginViewsConfirmDestructive = sensitive(
  boolSetting({
    id: "pluginViews.confirmDestructive",
    default: true,
    description:
      "A package button that deletes, removes or discards (see the destructive words) asks for a second tap before it sends.",
    ui: { tab: "Plugins", group, label: "Confirm destructive buttons" },
  }),
);

export const PLUGIN_PANEL_SETTINGS = [
  ...labels.list,
  pluginViewsMaxRows,
  pluginViewsMaxShare,
  pluginViewsMaxSharePhone,
  pluginViewsFocusShare,
  pluginViewsFocusSharePhone,
  pluginViewsHomeShare,
  pluginViewsConfirmDestructive,
] as const;

export interface PluginPanelConfig {
  readonly confirmText: string;
  readonly pageClose: string;
  readonly pageHints: string;
  readonly pageEmpty: string;
  readonly maxRows: number;
  readonly maxShare: number;
  readonly maxSharePhone: number;
  readonly focusShare: number;
  readonly focusSharePhone: number;
  readonly homeShare: number;
  readonly confirmDestructive: boolean;
}

export function pluginPanelConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PluginPanelConfig {
  return {
    ...labels.read(get),
    maxRows: get(pluginViewsMaxRows),
    maxShare: get(pluginViewsMaxShare),
    maxSharePhone: get(pluginViewsMaxSharePhone),
    focusShare: get(pluginViewsFocusShare),
    focusSharePhone: get(pluginViewsFocusSharePhone),
    homeShare: get(pluginViewsHomeShare),
    confirmDestructive: get(pluginViewsConfirmDestructive),
  };
}
