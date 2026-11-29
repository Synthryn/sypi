import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";
import { labelSettings } from "./label-table.ts";
import {
  PLUGIN_INTENT_SETTINGS,
  pluginIntentsConfig,
  type PluginIntentsConfig,
} from "./plugin-intents.ts";
import {
  PLUGIN_TEXTAREA_SETTINGS,
  pluginTextAreaConfig,
  type PluginTextAreaConfig,
} from "./plugin-textarea.ts";

const labels = labelSettings("pluginViews", "Plugins", "Plugin surfaces", {
  frameTitle: [
    "Provenance line",
    "{package}",
    "The host's label over a package's view, before the view's title; {package} is the package's name.",
  ],
  frameStart: [
    "Frame start",
    "",
    "Extra host label after the view's title in a package's frame; empty shows none.",
  ],
  applyLabel: [
    "Apply button",
    "Apply",
    "Button that sends a package's text field; {label} is the field's label if the wording uses it.",
  ],
  selectedMark: [
    "Selected mark",
    "✓ ",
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
    "{package}",
    "The host's line over a package's sidebar module; {package} is the package's display name, {origin} where it came from.",
  ],
  collapseLabel: ["Collapse button", "Collapse", "Button that folds a sidebar module."],
  expandLabel: ["Expand button", "Expand", "Button that unfolds a sidebar module."],
  moreLabel: [
    "More button",
    "Show {n} more",
    "Button that shows the rest of a long result; {n} is how many.",
  ],
  lessLabel: ["Less button", "Show less", "Button that shortens a long result again."],
  insertedText: [
    "Added to message text",
    "Added to your message",
    "Shown after a package button put text in the message you are writing.",
  ],
  copiedText: [
    "Copied text",
    "Copied",
    "Shown after a package button copied text to the clipboard.",
  ],
  openedText: [
    "Opened text",
    "Opened in the editor",
    "Shown after a package button opened a file in the editor pane.",
  ],
  attachedText: [
    "Attached text",
    "Attached to your message",
    "Shown after a package button attached a picture to the message you are writing.",
  ],
  intentRefusedText: [
    "Client request refused text",
    "That request is not available here",
    "Shown when a package button asks the client for something it cannot do now.",
  ],
  truncatedLabel: [
    "Truncated chip",
    "truncated",
    "Chip on a result card whose package cut the content short.",
  ],
  cellIn: [
    "Cell input label",
    "In [{n}]",
    "Label over a notebook cell's source; {n} is its run count (a space when it never ran).",
  ],
  cellOut: [
    "Cell output label",
    "Out [{n}]",
    "Label over what a notebook cell printed; {n} is its run count (a space when it never ran).",
  ],
  cellNumber: [
    "Cell position",
    "#{n}",
    "Shown beside a notebook cell's label; {n} is its position in the notebook, from 0.",
  ],
  cellCount: [
    "Cell count chip",
    "{n} cells",
    "Chip on a notebook result; {n} is how many cells the notebook has.",
  ],
  cellPictures: [
    "Cell pictures line",
    "{n} picture(s) below",
    "Line under a cell's outputs when they hold pictures; {n} is how many.",
  ],
  emptyResult: ["Empty result text", "No details", "Shown for a result with nothing to list."],
  historyShow: [
    "Earlier panel line",
    "{package}: panel from an earlier session (show)",
    "One collapsed line standing for a panel a package published before this run began; {package} is the package.",
  ],
  historyHide: [
    "Earlier panel hide line",
    "{package}: panel from an earlier session (hide)",
    "The line over an opened panel from an earlier session; choosing it collapses the panel again.",
  ],
  progressFill: [
    "Progress fill glyph",
    "█",
    "Glyph drawn for the done part of a package's progress bar.",
  ],
  progressEmpty: [
    "Progress empty glyph",
    "░",
    "Glyph drawn for the part of a package's progress bar still to do.",
  ],
  imageOutside: [
    "Picture outside text",
    "{alt} ({path}) is outside the workspace and the package's data folder",
    "Shown instead of a package's picture that is not in the workspace or its data folder; {path} and {alt} are the package's own words.",
  ],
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
export const pluginViewsIntents = boolSetting({
  id: "pluginViews.intents",
  default: true,
  description:
    "Let a package's buttons put text in your message, copy it or open a file in the editor pane (nothing is sent; you still press the button).",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Buttons that fill the message" },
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

const chipGroup = (label: string) => ({ tab: "Plugins", group: "Plugin status chips", label });
export const pluginViewsSuccessGlyphs = textSetting({
  id: "pluginViews.successGlyphs",
  default: "✓ ✔",
  empty: true,
  description: "Glyphs (separated by spaces) that start a green status chip in a plugin's text.",
  ui: chipGroup("Success glyphs"),
});
export const pluginViewsDangerGlyphs = textSetting({
  id: "pluginViews.dangerGlyphs",
  default: "✗ ✘ ×",
  empty: true,
  description: "Glyphs (separated by spaces) that start a red status chip in a plugin's text.",
  ui: chipGroup("Failure glyphs"),
});
export const pluginViewsWarningGlyphs = textSetting({
  id: "pluginViews.warningGlyphs",
  default: "⚠ ◐ ⏳",
  empty: true,
  description: "Glyphs (separated by spaces) that start an amber status chip in a plugin's text.",
  ui: chipGroup("Warning glyphs"),
});
export const pluginViewsInfoGlyphs = textSetting({
  id: "pluginViews.infoGlyphs",
  default: "● ○ ▶ ◌",
  empty: true,
  description: "Glyphs (separated by spaces) that start a blue status chip in a plugin's text.",
  ui: chipGroup("Progress glyphs"),
});
export const pluginViewsDestructiveWords = textSetting({
  id: "pluginViews.destructiveWords",
  default: "delete, remove, clear, revoke, forget, uninstall, drop",
  empty: true,
  description: "Words (comma separated) that make a plugin button start a red, destructive style.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Destructive button words" },
});
export const pluginViewsResultRows = intSetting({
  id: "pluginViews.resultRows",
  default: 12,
  min: 1,
  max: 500,
  description: "Rows a structured plugin result shows before offering the rest.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Result rows" },
});
export const pluginViewsProgressWidth = intSetting({
  id: "pluginViews.progressWidth",
  default: 20,
  min: 4,
  max: 80,
  description: "Cells wide a package's progress bar is drawn.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Progress bar width" },
});
export const pluginViewsProgressPercent = boolSetting({
  id: "pluginViews.progressPercent",
  default: true,
  description: "Show the percentage after a package's progress bar.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Progress percentage" },
});
export const pluginViewsMaxRows = intSetting({
  id: "pluginViews.maxRows",
  default: 100,
  min: 3,
  max: 100,
  description:
    "Tallest the plugin panel above the composer grows before it scrolls (rows). The default lets it use the room the window gives it.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Panel max height" },
});
export const pluginViewsMaxShare = intSetting({
  id: "pluginViews.maxShare",
  default: 75,
  min: 10,
  max: 100,
  description:
    "Tallest the plugin panel grows as a percentage of the window's rows, so the conversation keeps its room on a short window.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Panel max height (% of window)" },
});
export const pluginViewsDockedPanels = textSetting({
  id: "pluginViews.dockedPanels",
  default: "",
  empty: true,
  description:
    "Packages (comma separated, by package id) whose panel stays in a sidebar, with live buttons and fields, instead of above the composer.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Panels docked in a sidebar" },
});
export const pluginViewsDockSide = choiceSetting({
  id: "pluginViews.dockSide",
  default: "left",
  options: ["left", "right"] as const,
  description: "Sidebar the docked package panels use.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Docked panel side" },
});
export const pluginViewsImageMaxColumns = intSetting({
  id: "pluginViews.imageMaxColumns",
  default: 0,
  min: 0,
  max: 400,
  description:
    "Widest a picture in a plugin panel is drawn (cells); 0 fills the panel width. Independent of the transcript image width.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Panel image max width" },
});
export const pluginViewsImageCellPixels = intSetting({
  id: "pluginViews.imageCellPixels",
  default: 32,
  min: 8,
  max: 64,
  description:
    "Widest a terminal cell is in pixels. A panel picture is never drawn larger than the renderer's 4096-pixel limit allows at this cell size; lower it on a terminal with small cells to draw wider.",
  ui: { tab: "Plugins", group: "Plugin surfaces", label: "Panel image cell size (px)" },
});

export const PLUGIN_VIEWS_SETTINGS = [
  ...labels.list,
  ...PLUGIN_INTENT_SETTINGS,
  ...PLUGIN_TEXTAREA_SETTINGS,
  pluginViewsShow,
  pluginViewsCommands,
  pluginViewsIntents,
  pluginViewsHiddenCommands,
  pluginViewsSidebar,
  pluginViewsDefaultSide,
  pluginViewsDefaultExpanded,
  pluginViewsDockedPanels,
  pluginViewsDockSide,
  pluginViewsSuccessGlyphs,
  pluginViewsDangerGlyphs,
  pluginViewsWarningGlyphs,
  pluginViewsInfoGlyphs,
  pluginViewsDestructiveWords,
  pluginViewsResultRows,
  pluginViewsProgressWidth,
  pluginViewsProgressPercent,
  pluginViewsMaxRows,
  pluginViewsMaxShare,
  pluginViewsImageMaxColumns,
  pluginViewsImageCellPixels,
] as const;

export type PluginViewsConfig = ReturnType<typeof labels.read> &
  PluginIntentsConfig &
  PluginTextAreaConfig & {
    readonly show: boolean;
    readonly commands: boolean;
    readonly intents: boolean;
    readonly hiddenCommands: string;
    readonly sidebar: string;
    readonly defaultSide: "left" | "right";
    readonly defaultExpanded: boolean;
    readonly dockedPanels: string;
    readonly dockSide: "left" | "right";
    readonly successGlyphs: string;
    readonly dangerGlyphs: string;
    readonly warningGlyphs: string;
    readonly infoGlyphs: string;
    readonly destructiveWords: string;
    readonly resultRows: number;
    readonly progressWidth: number;
    readonly progressPercent: boolean;
    readonly maxRows: number;
    readonly maxShare: number;
    readonly imageMaxColumns: number;
    readonly imageCellPixels: number;
  };

export function pluginViewsConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): PluginViewsConfig {
  return {
    ...labels.read(get),
    ...pluginIntentsConfig(get),
    ...pluginTextAreaConfig(get),
    show: get(pluginViewsShow),
    commands: get(pluginViewsCommands),
    intents: get(pluginViewsIntents),
    hiddenCommands: get(pluginViewsHiddenCommands),
    sidebar: get(pluginViewsSidebar),
    defaultSide: get(pluginViewsDefaultSide),
    defaultExpanded: get(pluginViewsDefaultExpanded),
    dockedPanels: get(pluginViewsDockedPanels),
    dockSide: get(pluginViewsDockSide),
    successGlyphs: get(pluginViewsSuccessGlyphs),
    dangerGlyphs: get(pluginViewsDangerGlyphs),
    warningGlyphs: get(pluginViewsWarningGlyphs),
    infoGlyphs: get(pluginViewsInfoGlyphs),
    destructiveWords: get(pluginViewsDestructiveWords),
    resultRows: get(pluginViewsResultRows),
    progressWidth: get(pluginViewsProgressWidth),
    progressPercent: get(pluginViewsProgressPercent),
    maxRows: get(pluginViewsMaxRows),
    maxShare: get(pluginViewsMaxShare),
    imageMaxColumns: get(pluginViewsImageMaxColumns),
    imageCellPixels: get(pluginViewsImageCellPixels),
  };
}
