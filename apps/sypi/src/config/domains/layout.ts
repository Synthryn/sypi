import { boolSetting, choiceSetting, intSetting } from "../registry.ts";

const ui = (group: string, label: string) => ({ tab: "Layout", group, label });

export const density = choiceSetting({
  id: "layout.density",
  default: "default",
  options: ["comfortable", "compact", "default"] as const,
  description:
    "Spacing and row heights: comfortable is roomiest; default gives one-row lists and controls on a character grid; compact gives one-row lists everywhere.",
  ui: ui("Spacing", "Density"),
});

export const leftSidebarMinColumns = intSetting({
  id: "layout.leftSidebarMinColumns",
  default: 110,
  min: 20,
  max: 400,
  description: "Terminal width from which the left sidebar shows (Full interface).",
  ui: ui("Sidebars", "Left sidebar from width"),
});

export const rightSidebarMinColumns = intSetting({
  id: "layout.rightSidebarMinColumns",
  default: 100,
  min: 20,
  max: 400,
  description: "Terminal width from which the right sidebar shows (Full interface).",
  ui: ui("Sidebars", "Right sidebar from width"),
});

export const leftSidebarWidth = intSetting({
  id: "layout.leftSidebarWidth",
  default: 30,
  min: 8,
  max: 80,
  description: "Columns taken by the left sidebar.",
  ui: ui("Sidebars", "Left sidebar width"),
});

export const rightSidebarWidth = intSetting({
  id: "layout.rightSidebarWidth",
  default: 32,
  min: 8,
  max: 80,
  description: "Columns taken by the right sidebar.",
  ui: ui("Sidebars", "Right sidebar width"),
});

export const compactHeaderColumns = intSetting({
  id: "layout.compactHeaderColumns",
  default: 60,
  min: 10,
  max: 400,
  description: "Below this terminal width the header drops its padding to a single tight row.",
  ui: ui("Narrow and short windows", "Compact header below width"),
});

export const condenseRows = intSetting({
  id: "layout.condenseRows",
  default: 24,
  min: 4,
  max: 200,
  description: "Below this terminal height the todo stack and intent line are not drawn.",
  ui: ui("Narrow and short windows", "Condense below height"),
});

export const dockMinRows = intSetting({
  id: "layout.dockMinRows",
  default: 6,
  min: 1,
  max: 100,
  description:
    "Rows the approval panel always keeps (it scrolls inside), so its answers stay reachable.",
  ui: ui("Heights", "Approval panel minimum height"),
});

export const minTranscriptRows = intSetting({
  id: "layout.minTranscriptRows",
  default: 4,
  min: 1,
  max: 100,
  description:
    "Rows the transcript always keeps; the todo stack and the approval panel shrink (and scroll) first.",
  ui: ui("Heights", "Transcript minimum height"),
});

export const todoMaxRows = intSetting({
  id: "layout.todoMaxRows",
  default: 12,
  min: 1,
  max: 100,
  description: "Tallest the todo stack above the composer grows before it scrolls.",
  ui: ui("Heights", "Todo stack max height"),
});

export const dockMaxRows = intSetting({
  id: "layout.dockMaxRows",
  default: 16,
  min: 3,
  max: 100,
  description:
    "Tallest the approval panel grows before it scrolls; opened with Show all, it may take half the window.",
  ui: ui("Heights", "Approval panel max height"),
});

export const dockPills = boolSetting({
  id: "layout.dockPills",
  default: false,
  description:
    "Show a row of pills above the composer: the jobs, agents and todo counts and any package's status segment, each only while it has something to say.",
  ui: ui("Dock", "Status pills above the composer"),
});

export const todosInSidebar = boolSetting({
  id: "layout.todosInSidebar",
  default: true,
  description: "Show the todo stack in the right sidebar when it is wide enough to show.",
  ui: ui("Sidebars", "Todos in the sidebar"),
});

export const todoSummaryBelowColumns = intSetting({
  id: "layout.todoSummaryBelowColumns",
  default: 44,
  min: 10,
  max: 400,
  description: "Below this terminal width the todo stack collapses to a one-line summary.",
  ui: ui("Narrow and short windows", "Todo summary below width"),
});

export const hintsOneRow = boolSetting({
  id: "layout.hintsOneRow",
  default: true,
  description:
    "Keep the key hints of a page on one row: when they do not fit, the least important are left out (Esc and Enter stay). Off: they wrap onto more rows.",
  ui: ui("Spacing", "Key hints on one row"),
});
