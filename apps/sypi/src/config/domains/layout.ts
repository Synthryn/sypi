import { boolSetting, choiceSetting, intSetting } from "../registry.ts";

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
  default: 100,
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

export const dockMinRows = intSetting({
  id: "layout.dockMinRows",
  default: 6,
  min: 1,
  max: 100,
  description:
    "Rows the approval panel always keeps (it scrolls inside), so its answers stay reachable.",
  ui: ui("Approval panel minimum height"),
});

export const minTranscriptRows = intSetting({
  id: "layout.minTranscriptRows",
  default: 4,
  min: 1,
  max: 100,
  description:
    "Rows the transcript always keeps; the todo stack and the approval panel shrink (and scroll) first.",
  ui: ui("Transcript minimum height"),
});

export const todoMaxRows = intSetting({
  id: "layout.todoMaxRows",
  default: 12,
  min: 1,
  max: 100,
  description: "Tallest the todo stack above the composer grows before it scrolls.",
  ui: ui("Todo stack max height"),
});

export const dockMaxRows = intSetting({
  id: "layout.dockMaxRows",
  default: 16,
  min: 3,
  max: 100,
  description: "Tallest the approval panel grows before it scrolls.",
  ui: ui("Approval panel max height"),
});

export const todosInSidebar = boolSetting({
  id: "layout.todosInSidebar",
  default: true,
  description: "Show the todo stack in the right sidebar when it is wide enough to show.",
  ui: ui("Todos in the sidebar"),
});

export const todoSummaryBelowColumns = intSetting({
  id: "layout.todoSummaryBelowColumns",
  default: 44,
  min: 10,
  max: 400,
  description: "Below this terminal width the todo stack collapses to a one-line summary.",
  ui: ui("Todo summary below width"),
});

export const hintsOneRow = boolSetting({
  id: "layout.hintsOneRow",
  default: true,
  description:
    "Keep the key hints of a page on one row: when they do not fit, the least important are left out (Esc and Enter stay). Off: they wrap onto more rows.",
  ui: ui("Key hints on one row"),
});
