import {
  boolSetting,
  choiceSetting,
  intSetting,
  textSetting,
  type SettingDefinition,
} from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Small screens", label });

const autoCompact = boolSetting({
  id: "responsive.autoCompact",
  default: true,
  description:
    "Use the compact density automatically while the window is small, so a phone terminal keeps its rows; a short window also keeps one row for an empty composer.",
  ui: ui("Compact when small"),
});
const compactBelowColumns = intSetting({
  id: "responsive.compactBelowColumns",
  default: 64,
  min: 10,
  max: 400,
  description: "Below this width in columns the window counts as small.",
  ui: ui("Small below width"),
});
const compactBelowRows = intSetting({
  id: "responsive.compactBelowRows",
  default: 24,
  min: 4,
  max: 200,
  description: "Below this height in rows the window counts as small.",
  ui: ui("Small below height"),
});
const narrowColumns = intSetting({
  id: "responsive.narrowColumns",
  default: 60,
  min: 10,
  max: 400,
  description:
    "Below this width, pages stack their rows (names above their details) and drop hints for keys a phone keyboard lacks.",
  ui: ui("Stack rows below width"),
});
const composerHintColumns = intSetting({
  id: "responsive.composerHintColumns",
  default: 76,
  min: 10,
  max: 400,
  description: "The composer shows its quiet key hint beside Send from this width in columns.",
  ui: ui("Composer hint from width"),
});
const composerKeyColumns = intSetting({
  id: "responsive.composerKeyColumns",
  default: 56,
  min: 10,
  max: 400,
  description: "The composer draws the key cap next to Send and Stop from this width in columns.",
  ui: ui("Composer key caps from width"),
});
const composerGaugeColumns = intSetting({
  id: "responsive.composerGaugeColumns",
  default: 60,
  min: 10,
  max: 400,
  description: "Below this width the composer's context gauge is drawn short.",
  ui: ui("Full context gauge from width"),
});
const menuButton = choiceSetting({
  id: "responsive.menuButton",
  default: "always",
  options: ["narrow", "always", "never"] as const,
  description:
    "A button in the header that opens the command palette: a way in without a key chord. Narrow shows it below the stacking width.",
  ui: ui("Menu button"),
});
const menuLabel = textSetting({
  id: "responsive.menuLabel",
  default: "Menu",
  description: "What the header's menu button says.",
  ui: ui("Menu button label"),
});
const overflowLabel = textSetting({
  id: "responsive.overflowLabel",
  default: "More",
  description:
    "What the header's overflow button says below the stacking width, where the model, Settings and Plugins fold into one menu.",
  ui: ui("Header overflow label"),
});

const panelsButton = boolSetting({
  id: "responsive.panelsButton",
  default: true,
  description:
    "While a sidebar has no room beside the conversation, a header button opens it as a drawer over it.",
  ui: ui("Panels button"),
});
const panelsLabel = textSetting({
  id: "responsive.panelsLabel",
  default: "Panels",
  description: "What the header's panels button and the drawer's title say.",
  ui: ui("Panels label"),
});
const closeLabel = textSetting({
  id: "responsive.closeLabel",
  default: "Close",
  description: "What the drawer's close button says.",
  ui: ui("Drawer close label"),
});

const loadMoreLabel = textSetting({
  id: "responsive.loadMoreLabel",
  default: "Load more ({count})",
  description:
    "The button at the end of a long list that shows its next rows; {count} is how many are left.",
  ui: ui("Load more label"),
});

export const RESPONSIVE_SETTINGS: readonly SettingDefinition[] = [
  autoCompact,
  compactBelowColumns,
  compactBelowRows,
  narrowColumns,
  composerHintColumns,
  composerKeyColumns,
  composerGaugeColumns,
  menuButton,
  menuLabel,
  overflowLabel,
  panelsButton,
  panelsLabel,
  closeLabel,
  loadMoreLabel,
];

export interface ResponsiveConfig {
  readonly autoCompact: boolean;
  readonly compactBelowColumns: number;
  readonly compactBelowRows: number;
  readonly narrowColumns: number;
  readonly composerHintColumns: number;
  readonly composerKeyColumns: number;
  readonly composerGaugeColumns: number;
  readonly menuButton: "narrow" | "always" | "never";
  readonly menuLabel: string;
  readonly overflowLabel: string;
  readonly panelsButton: boolean;
  readonly panelsLabel: string;
  readonly closeLabel: string;
  readonly loadMoreLabel: string;
}

export function responsiveConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ResponsiveConfig {
  return {
    autoCompact: get(autoCompact),
    compactBelowColumns: get(compactBelowColumns),
    compactBelowRows: get(compactBelowRows),
    narrowColumns: get(narrowColumns),
    composerHintColumns: get(composerHintColumns),
    composerKeyColumns: get(composerKeyColumns),
    composerGaugeColumns: get(composerGaugeColumns),
    menuButton: get(menuButton),
    menuLabel: get(menuLabel),
    overflowLabel: get(overflowLabel),
    panelsButton: get(panelsButton),
    panelsLabel: get(panelsLabel),
    closeLabel: get(closeLabel),
    loadMoreLabel: get(loadMoreLabel),
  };
}
