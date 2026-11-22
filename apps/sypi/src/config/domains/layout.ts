import { choiceSetting, intSetting } from "../registry.ts";

const ui = (label: string) => ({ tab: "Appearance", group: "Layout", label });

export const density = choiceSetting({
  id: "layout.density",
  default: "comfortable",
  options: ["comfortable", "compact"] as const,
  description: "Spacing between and inside surfaces.",
  ui: ui("Density"),
});

export const composition = choiceSetting({
  id: "layout.composition",
  default: "full",
  options: ["full", "minimal"] as const,
  description:
    "Full: header, sidebars, todos and intent. Minimal: transcript, composer and one status line.",
  ui: ui("Composition"),
});

export const leftSidebarMinColumns = intSetting({
  id: "layout.leftSidebarMinColumns",
  default: 110,
  min: 20,
  max: 400,
  description: "Terminal width from which the left sidebar shows (Full composition).",
  ui: ui("Left sidebar from width"),
});

export const rightSidebarMinColumns = intSetting({
  id: "layout.rightSidebarMinColumns",
  default: 160,
  min: 20,
  max: 400,
  description: "Terminal width from which the right sidebar shows (Full composition).",
  ui: ui("Right sidebar from width"),
});

export const leftSidebarWidth = intSetting({
  id: "layout.leftSidebarWidth",
  default: 28,
  min: 8,
  max: 80,
  description: "Columns taken by the left sidebar.",
  ui: ui("Left sidebar width"),
});

export const rightSidebarWidth = intSetting({
  id: "layout.rightSidebarWidth",
  default: 32,
  min: 8,
  max: 80,
  description: "Columns taken by the right sidebar.",
  ui: ui("Right sidebar width"),
});

export const compactHeaderColumns = intSetting({
  id: "layout.compactHeaderColumns",
  default: 60,
  min: 10,
  max: 400,
  description: "Below this terminal width the header drops its padding to a single tight row.",
  ui: ui("Compact header below width"),
});

export const condenseRows = intSetting({
  id: "layout.condenseRows",
  default: 24,
  min: 4,
  max: 200,
  description: "Below this terminal height the todo stack and intent line are not drawn.",
  ui: ui("Condense below height"),
});
