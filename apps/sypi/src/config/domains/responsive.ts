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

const modalSize = (id: "Sm" | "Md" | "Lg" | "Xl", columns: number, name: string) =>
  intSetting({
    id: `responsive.modal${id}`,
    default: columns,
    min: 30,
    max: 300,
    description: `Width in columns of the ${name} modal. A dialog asks for a width and gets the smallest standard size that holds it.`,
    ui: {
      tab: "Appearance",
      group: "Modal sizes",
      label: `${name[0]?.toUpperCase()}${name.slice(1)} modal width`,
    },
  });
const modalSm = modalSize("Sm", 56, "small");
const modalMd = modalSize("Md", 72, "medium");
const modalLg = modalSize("Lg", 90, "large");
const modalXl = modalSize("Xl", 120, "extra large");

export const RESPONSIVE_SETTINGS: readonly SettingDefinition[] = [
  autoCompact,
  compactBelowColumns,
  compactBelowRows,
  narrowColumns,
  menuButton,
  menuLabel,
  panelsButton,
  panelsLabel,
  closeLabel,
  modalSm,
  modalMd,
  modalLg,
  modalXl,
];

export interface ResponsiveConfig {
  readonly autoCompact: boolean;
  readonly compactBelowColumns: number;
  readonly compactBelowRows: number;
  readonly narrowColumns: number;
  readonly menuButton: "narrow" | "always" | "never";
  readonly menuLabel: string;
  readonly panelsButton: boolean;
  readonly panelsLabel: string;
  readonly closeLabel: string;
  /** Standard modal widths in columns, smallest first. */
  readonly modalWidths: readonly [number, number, number, number];
}

export function responsiveConfig(
  get: <T>(definition: SettingDefinition<T>) => T,
): ResponsiveConfig {
  return {
    autoCompact: get(autoCompact),
    compactBelowColumns: get(compactBelowColumns),
    compactBelowRows: get(compactBelowRows),
    narrowColumns: get(narrowColumns),
    menuButton: get(menuButton),
    menuLabel: get(menuLabel),
    panelsButton: get(panelsButton),
    panelsLabel: get(panelsLabel),
    closeLabel: get(closeLabel),
    modalWidths: [get(modalSm), get(modalMd), get(modalLg), get(modalXl)],
  };
}
