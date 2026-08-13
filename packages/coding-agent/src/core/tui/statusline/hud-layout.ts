/**
 * sypi-statusline/hud-layout — the segment registry and the width math over it:
 * the default id order per line, the profile whitelist walk, responsive
 * segment wrapping, and the two join idioms (hard chip cells on primary rows,
 * soft ` · ` separators on detail rows). Knows segment widths, never segment
 * contents.
 */
import { visibleWidth } from "../../../extension-api.ts";
import type { Segment, Span, ThemeBgToken } from "./hud-types.ts";

export const SEP: Span = { color: "dim", text: " · " };
/** Hard cell separator for line 1 (U+258F LEFT ONE EIGHTH BLOCK). */
export const CELL_SEP: Span = { color: "dim", text: "▏" };
/** Chip background for line-1 segment cells (subtle, theme-driven). */
const CELL_BG: ThemeBgToken = "customMessageBg";

function segmentWidth(segment: Segment): number {
  return segment.spans.reduce((acc, span) => acc + visibleWidth(span.text), 0);
}

export function segmentsWidth(segments: readonly Segment[], sepWidth: number, pad: number): number {
  const content = segments.reduce((acc, segment) => acc + segmentWidth(segment) + pad, 0);
  return content + Math.max(0, segments.length - 1) * sepWidth;
}

/** Pack complete segments into rows without splitting a chip or separator. */
export function wrapSegments(
  segments: readonly Segment[],
  columns: number,
  separator: string,
  pad: number = 0,
): Segment[][] {
  const width = Math.max(1, Math.floor(columns));
  const separatorWidth = visibleWidth(separator);
  const rows: Segment[][] = [];
  let row: Segment[] = [];
  let rowWidth = 0;
  for (const segment of segments) {
    const nextWidth = segmentWidth(segment) + pad;
    if (row.length > 0 && rowWidth + separatorWidth + nextWidth > width) {
      rows.push(row);
      row = [];
      rowWidth = 0;
    }
    if (row.length > 0) rowWidth += separatorWidth;
    row.push(segment);
    rowWidth += nextWidth;
  }
  if (row.length > 0) rows.push(row);
  return rows;
}

/** Join line-2 segments with soft ` · ` separators. */
export function joinSoft(segments: readonly Segment[]): Span[] {
  const line: Span[] = [];
  segments.forEach((segment, i) => {
    if (i > 0) line.push({ ...SEP });
    line.push(...segment.spans);
  });
  return line;
}

/** Join line-1 segments as hard chip cells: `▏`-separated, each on CELL_BG. */
export function joinCells(segments: readonly Segment[]): Span[] {
  const line: Span[] = [];
  segments.forEach((segment, i) => {
    if (i > 0) line.push({ ...CELL_SEP });
    line.push({ color: "text", text: " ", bg: CELL_BG });
    for (const span of segment.spans) line.push({ ...span, bg: CELL_BG });
    line.push({ color: "text", text: " ", bg: CELL_BG });
  });
  return line;
}

/** Line-1 cell ids in default display order (left → right). */
export const CELL_ORDER_DEFAULT: readonly string[] = [
  "blocked",
  "model",
  "context",
  "usageLimit",
  "tps",
  "follow",
  "branch",
  "profile",
  "agent",
  "agentsPill",
];

/** Line-2 soft segment ids in default display order (left → right). */
export const SOFT_ORDER_DEFAULT: readonly string[] = [
  "cost",
  "cache",
  "tokens",
  "latency",
  "egress",
  "usage",
  "elapsed",
  "tempo",
  "goal",
  "dir",
  "plan",
];

/** Every configurable segment id, line-1 cells then line-2 soft segments. */
export const STATUSLINE_SEGMENT_IDS: readonly string[] = [
  ...CELL_ORDER_DEFAULT,
  ...SOFT_ORDER_DEFAULT,
];

/**
 * Emit a line's segments in `order` (a whitelist: ids from the other line are
 * skipped, unlisted ids stay hidden). Absent or empty falls back to the
 * built-in default order, so existing profiles render exactly as before.
 */
export function orderedSegments(
  byId: Record<string, readonly Segment[]>,
  order: readonly string[] | undefined,
  defaults: readonly string[],
): Segment[] {
  const ids = order === undefined || order.length === 0 ? defaults : order;
  const out: Segment[] = [];
  for (const id of ids) {
    const segments = byId[id];
    if (segments === undefined) continue;
    out.push(...segments);
  }
  return out;
}
