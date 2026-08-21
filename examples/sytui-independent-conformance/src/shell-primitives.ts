import type { ResponsivePrimitiveInput } from "@sytui/primitives";

import type { ShellSnapshot, ShellTarget } from "./shell.js";

const NAV_ITEMS = Object.freeze([
  { id: "overview", label: "overview" },
  { id: "runs", label: "runs" },
  { id: "settings", label: "settings" },
]);
const SIDEBAR_ITEMS = Object.freeze([
  { id: "workspace", label: "workspace" },
  { id: "components", label: "components" },
  { id: "docs", label: "docs" },
]);
const TAB_ITEMS = Object.freeze([
  { id: "summary", label: "summary" },
  { id: "activity", label: "activity" },
  { id: "output", label: "output" },
]);
const JOB_ROWS = Object.freeze([
  ["build", "ready", "12s"],
  ["tests", "running", "8s"],
  ["release", "queued", "--"],
  ["docs", "ready", "3s"],
  ["audit", "blocked", "--"],
]);
const RECENT_FILES = Object.freeze(["README.md", "PLAN.md", "DECISIONS.md"]);

export function shellPrimitives(state: ShellSnapshot): readonly ResponsivePrimitiveInput[] {
  return Object.freeze([
    {
      id: 1n,
      kind: "navbar",
      label: "sytui workspace",
      items: NAV_ITEMS.map((item) => ({ id: stableId(item.id), label: item.label })),
      selectedIndex: state.navbar.activeIndex,
    },
    {
      id: 2n,
      kind: "sidebar",
      label: "explorer",
      items: SIDEBAR_ITEMS.map((item) => ({ id: stableId(item.id), label: item.label })),
      selectedIndex: state.sidebar.activeIndex,
    },
    {
      id: 3n,
      kind: "panel",
      label: "workspace overview",
      content: [
        `view: ${TAB_ITEMS[state.tabs.activeIndex]?.label ?? "none"}`,
        `filter: ${state.search.value || "all jobs"}`,
        `focus: ${state.target}`,
      ],
    },
    {
      id: 4n,
      kind: "tabs",
      label: "views",
      items: TAB_ITEMS.map((item) => ({ id: stableId(item.id), label: item.label })),
      selectedIndex: state.tabs.activeIndex,
    },
    {
      id: 5n,
      kind: "table",
      label: "jobs",
      columns: [
        { id: "name", label: "name" },
        { id: "state", label: "state" },
        { id: "age", label: "age" },
      ],
      rows: JOB_ROWS.slice(state.jobs.start, state.jobs.end),
    },
    {
      id: 6n,
      kind: "chart",
      label: "throughput",
      points: [0.2, 0.48, 0.62, 0.81, 0.74],
    },
    {
      id: 7n,
      kind: "editor",
      label: "filter jobs",
      content: [state.search.value || "type to filter jobs"],
    },
    {
      id: 8n,
      kind: "list",
      label: "recent files",
      items: RECENT_FILES.map((label, index) => ({ id: BigInt(index + 1), label })),
    },
    {
      id: 9n,
      kind: "dialog",
      label: "run details",
      content: state.dialog.open
        ? [
            "choose an action",
            `note: ${state.modalInput.value || "type a note"}`,
            "confirm or cancel",
          ]
        : ["closed", "press enter or click to open"],
      disabled: !state.dialog.open,
    },
  ]);
}

export function primitiveIdForTarget(target: ShellTarget): bigint {
  switch (target) {
    case "navbar":
      return 1n;
    case "sidebar":
      return 2n;
    case "tabs":
      return 4n;
    case "jobs":
      return 5n;
    case "search":
      return 7n;
    case "dialog":
      return 9n;
  }
}

function stableId(value: string): bigint {
  return BigInt(
    Array.from(value).reduce((total, character) => total + (character.codePointAt(0) ?? 0), 0),
  );
}
