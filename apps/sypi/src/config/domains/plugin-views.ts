import { boolSetting, choiceSetting, textSetting, type SettingDefinition } from "../registry.ts";
import { labelSettings } from "./label-table.ts";

const labels = labelSettings("pluginViews", "Plugins", "Plugin surfaces", {
  frameTitle: [
    "Provenance line",
    "{package} · plugin",
    "The host's line over a package's view; {package} is the package that drew it.",
  ],
  frameStart: [
    "Frame start",
    "Plugin content",
    "The host's line that opens the content a package drew.",
  ],
  frameEnd: [
    "Frame end",
    "End plugin content",
    "The host's line that closes the content a package drew.",
  ],
  applyLabel: [
    "Apply button",
    "Apply {label}",
    "Button that sends a package's text field; {label} is the field's label.",
  ],
  selectedMark: [
    "Selected mark",
    "Selected: ",
    "Put before the choice a package's list currently has selected.",
  ],
  sentText: [
    "Sent text",
    "Action sent; awaiting a replacement view",
    "Shown after an action went to the package.",
  ],
  unavailableText: [
    "Unavailable text",
    "Action unavailable; refresh the contribution",
    "Shown when a control no longer belongs to the view on screen.",
  ],
  unknownText: [
    "Unknown outcome text",
    "Action outcome unknown; await a refreshed view before acting again",
    "Shown when an action was sent but its outcome is not known.",
  ],
  moduleFrame: [
    "Sidebar module frame",
    "SyPi · Plugin content · {origin}/{package}",
    "The host's line over a package's sidebar module.",
  ],
  collapseLabel: ["Collapse button", "Collapse", "Button that folds a sidebar module."],
  expandLabel: ["Expand button", "Expand", "Button that unfolds a sidebar module."],
  commandHint: [
    "Command description",
    "{description}",
    "How a package's slash command is described in the palette; {description} is its own text.",
  ],
});

export const pluginViewsShow = boolSetting({
  id: "pluginViews.show",
  default: true,
  description: "Draw the forms, lists and notices installed packages publish.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Show plugin views" },
});
export const pluginViewsCommands = boolSetting({
  id: "pluginViews.commands",
  default: true,
  description: "Offer the commands installed packages declare as slash commands.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Package slash commands" },
});
export const pluginViewsHiddenCommands = textSetting({
  id: "pluginViews.hiddenCommands",
  default: "memory-list, memory-update, memory-delete",
  empty: true,
  description:
    "Package commands (comma separated) that have their own surface and no slash command.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Hidden package commands" },
});
export const pluginViewsSidebar = textSetting({
  id: "pluginViews.sidebar",
  default: "",
  empty: true,
  description:
    'JSON list of sidebar module choices, each {"key":"<origin>/<package>/<id>","visible":true,"side":"left","position":0,"expanded":true}; empty keeps every module where its package put it.',
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Sidebar modules" },
});
export const pluginViewsDefaultSide = choiceSetting({
  id: "pluginViews.defaultSide",
  default: "right",
  options: ["left", "right"] as const,
  description: "Sidebar a plugin module uses when its package names none.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Default module side" },
});
export const pluginViewsDefaultExpanded = boolSetting({
  id: "pluginViews.defaultExpanded",
  default: true,
  description: "Whether a plugin sidebar module starts unfolded.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Modules start unfolded" },
});

export const PLUGIN_VIEWS_SETTINGS = [
  ...labels.list,
  pluginViewsShow,
  pluginViewsCommands,
  pluginViewsHiddenCommands,
  pluginViewsSidebar,
  pluginViewsDefaultSide,
  pluginViewsDefaultExpanded,
] as const;

export type PluginViewsConfig = ReturnType<typeof labels.read> & {
  readonly show: boolean;
  readonly commands: boolean;
  readonly hiddenCommands: string;
  readonly sidebar: string;
  readonly defaultSide: "left" | "right";
  readonly defaultExpanded: boolean;
};

export function pluginViewsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PluginViewsConfig {
  return {
    ...labels.read(get),
    show: get(pluginViewsShow),
    commands: get(pluginViewsCommands),
    hiddenCommands: get(pluginViewsHiddenCommands),
    sidebar: get(pluginViewsSidebar),
    defaultSide: get(pluginViewsDefaultSide),
    defaultExpanded: get(pluginViewsDefaultExpanded),
  };
}
