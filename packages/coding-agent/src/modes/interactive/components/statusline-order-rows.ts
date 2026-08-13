import { visibleWidth } from "@synthryn/sypi-tui";
import {
  statuslineSegmentGroups,
  STATUSLINE_SEGMENT_IDS,
} from "../../../core/tui/statusline/statusline-order.ts";

/** Rows the statusline editor can list: an order-view heading or a segment. */
export type EditorRow =
  | { readonly kind: "header"; readonly label: string }
  | { readonly kind: "segment"; readonly id: string };

/** A clickable footer action, mirroring a key the legend advertises. */
export interface EditorAction {
  readonly id: string;
  readonly text: string;
  readonly run: () => void;
}

export const MAX_VISIBLE = 12;
export const ACTION_GAP = "   ";
export const ACTION_INDENT = 2;

/** Legend wordings, widest first. The settings pane hands the submenu roughly
 *  half the terminal, so the full wording is cut on an 80-column terminal; a
 *  cut legend hides the very keys it exists to teach. */
const LEGENDS: readonly (readonly [string, string])[] = [
  [
    "↑/↓ or wheel selects  space or click toggles  shift+↑/↓ or [/] moves the selected segment",
    "a/enter applies  v view  c defaults  esc cancels  click footer actions",
  ],
  [
    "↑↓/wheel · space/click · shift+↑↓/[] move",
    "a/enter apply · v view · esc cancel · click footer",
  ],
  ["↑↓/wheel · click", "a/click · esc/click"],
];

/** Appended to the first legend line while the category view shows its tabs.
 *  The order view has no tabs, so its legend must not advertise keys the
 *  handler leaves unbound there. */
const TAB_HINT = "  ←→ tabs";

/** Legend while the order is pinned elsewhere: only the harmless keys. The
 *  tabbed spelling applies in the category view, whose tabs stay navigable. */
export const LOCKED_LEGEND = "v/click switches category/order view  esc/click close";
export const LOCKED_LEGEND_TABBED =
  "v/click switches category/order view  ←→/click tabs  esc/click close";

/** Legend while a restore-defaults is armed: only confirm/cancel apply. */
export const RESTORE_CONFIRM_LEGEND = "enter/click confirms preview · esc/click cancels editing";

/** The widest legend that fits whole; the shortest when none does. The tab
 *  hint rides the first line only when the category view is up. */
export function legendFor(
  width: number,
  tabbed: boolean,
  showView = true,
): readonly [string, string] {
  const candidates = LEGENDS.map(([line, rest]) => {
    const viewLine = showView ? line : line.replace("  v view", "").replace(" · v view", "");
    return [tabbed ? `${viewLine}${TAB_HINT}` : viewLine, rest] as const;
  });
  const fits = candidates.find((legend) => legend.every((line) => visibleWidth(line) <= width));
  return fits ?? LEGENDS[LEGENDS.length - 1] ?? ["", ""];
}

/** Category view: the active tab's group as plain segment rows; the tab strip
 *  (not a heading row) carries the group names. */
export function categoryRows(activeIndex: number): readonly EditorRow[] {
  const group = statuslineSegmentGroups()[activeIndex];
  if (group === undefined) return [];
  return group.ids.map((id) => ({ kind: "segment", id }) as const);
}

/** Order view: the shown segments in display order, then the hidden ones. */
export function orderRows(effective: readonly string[]): readonly EditorRow[] {
  const hidden = STATUSLINE_SEGMENT_IDS.filter((id) => !effective.includes(id));
  return [
    { kind: "header", label: `shown · ${effective.length}` } as const,
    ...effective.map((id) => ({ kind: "segment", id }) as const),
    ...(hidden.length === 0
      ? []
      : [
          { kind: "header", label: `hidden · ${hidden.length}` } as const,
          ...hidden.map((id) => ({ kind: "segment", id }) as const),
        ]),
  ];
}

export function firstSegmentId(rows: readonly EditorRow[]): string {
  for (const row of rows) if (row.kind === "segment") return row.id;
  return STATUSLINE_SEGMENT_IDS[0] ?? "";
}
