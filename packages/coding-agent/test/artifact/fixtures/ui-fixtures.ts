import type { MotionLevel } from "../../../src/core/tui/motion.ts";
import type { UiArtifactFixture, UiViewport } from "../ui-harness.ts";

export const UI_VIEWPORTS: readonly UiViewport[] = [
  { columns: 20, rows: 8 },
  { columns: 80, rows: 24 },
  { columns: 160, rows: 48 },
];

export const UI_MOTION_LEVELS: readonly MotionLevel[] = ["full", "reduced", "none"];

export const UI_ARTIFACT_FIXTURES: readonly UiArtifactFixture[] = [
  { id: "clean-first-run", legend: ["enter continue", "esc cancel"] },
  { id: "configured-idle", legend: ["enter send", "esc cancel"] },
  { id: "streaming", legend: ["esc stop"] },
  { id: "settled-tool-result", legend: ["enter continue", "esc cancel"] },
  { id: "failed-tool", legend: ["enter retry", "esc cancel"] },
  { id: "board", actions: [{ type: "key", key: "enter" }], legend: ["enter select", "esc close"] },
  {
    id: "picker-search",
    actions: [{ type: "text", text: "sypi" }],
    legend: ["enter select", "esc close"],
  },
  {
    id: "pointer-focus",
    actions: [{ type: "pointer", column: 1, row: 1 }],
    legend: ["enter select", "esc close"],
  },
  {
    id: "cancel",
    actions: [{ type: "key", key: "escape" }],
    legend: ["esc cancel"],
    requiresCancel: true,
  },
  {
    id: "resize",
    actions: [{ type: "resize", viewport: { columns: 20, rows: 8 } }],
    legend: ["enter continue", "esc cancel"],
  },
  { id: "teardown", legend: ["esc cancel"], requiresTeardown: true },
];
