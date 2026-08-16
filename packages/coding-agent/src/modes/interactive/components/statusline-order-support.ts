import {
  effectiveStatuslineOrder,
  statuslineSegmentDisplayName,
  STATUSLINE_SEGMENT_LABELS,
  STATUSLINE_SEGMENT_IDS,
} from "../../../core/tui/statusline/statusline-order.ts";
import type { HudStyle } from "../../../core/tui/statusline/controller.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";
import { truncateToWidth } from "@synthryn/sypi-tui";
import { theme } from "../theme/theme.ts";
import { categoryRows, type EditorRow, orderRows } from "./statusline-order-rows.ts";

export type EditorView = "category" | "order";

export interface StatuslineOrderEditorOptions {
  readonly profile: string;
  readonly order: readonly string[];
  readonly setOrder: (order: readonly string[]) => void;
  readonly pinnedBy?: string;
  readonly settings: () => StatuslineSettings;
  readonly modelName?: string;
  readonly done: (selectedValue?: string) => void;
}

export const PREVIEW_HUD_STYLE: HudStyle = {
  fg: (color, text) => theme.fg(color, text),
  bg: (bg, text) => theme.bg(bg, text),
};

export const MAX_EDITOR_WIDTH = 132;
export const SHIFT_UP_SEQUENCE = "\u001b[1;2A";
export const SHIFT_DOWN_SEQUENCE = "\u001b[1;2B";

export function insetLines(lines: readonly string[], inset: number): string[] {
  if (inset === 0) return [...lines];
  const padding = " ".repeat(inset);
  return lines.map((line) => (line === "" ? "" : `${padding}${line}`));
}

export function statuslineOrderSummary(order: readonly string[]): string {
  const count = effectiveStatuslineOrder(order).length;
  return count === STATUSLINE_SEGMENT_IDS.length ? "default" : `${count} shown`;
}

export function statuslinePanelRowBudget(): number {
  const rows = process.stdout.rows;
  if (typeof rows !== "number" || !Number.isFinite(rows) || rows <= 0) return 40;
  return Math.max(1, Math.floor(rows) - 5);
}

export function statuslineStatusText(
  selectedId: string,
  effective: readonly string[],
  view: EditorView,
  pinnedBy: string | undefined,
): string {
  const position = effective.indexOf(selectedId);
  const place =
    position === -1 ? "hidden" : `position ${position + 1}/${STATUSLINE_SEGMENT_IDS.length}`;
  const name = statuslineSegmentDisplayName(selectedId);
  const status = `${name} · ${place} · ${view} view`;
  return pinnedBy === undefined ? status : `${status} · read-only`;
}

export function statuslineSelectedDetailLines(
  width: number,
  selectedId: string,
  effective: readonly string[],
  view: EditorView,
  pinnedBy: string | undefined,
): readonly string[] {
  const name = statuslineSegmentDisplayName(selectedId);
  const description = STATUSLINE_SEGMENT_LABELS[selectedId] ?? "";
  return [
    theme.fg(
      "muted",
      truncateToWidth(
        `selected · ${statuslineStatusText(selectedId, effective, view, pinnedBy)}`,
        width,
        "",
      ),
    ),
    truncateToWidth(`  ${name} — ${description}`, width, "…"),
  ];
}

export function statuslineRows(
  view: EditorView,
  activeGroup: number,
  effective: readonly string[],
): readonly EditorRow[] {
  return view === "category" ? categoryRows(activeGroup) : orderRows(effective);
}
