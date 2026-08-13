/**
 * sypi-statusline/hud-layout — the segment registry and the width math over it:
 * the default id order per line, the profile whitelist walk, responsive
 * segment wrapping, and the two join idioms (hard chip cells on primary rows,
 * soft ` · ` separators on detail rows). Knows segment widths, never segment
 * contents.
 */
import { visibleWidth } from "../../../extension-api.ts";
import { truncateToWidth } from "../width.ts";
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

/**
 * Fit a band to one row. Important readings are marked sticky by the segment
 * builder; when one of them arrives late, the least important visible chips
 * make room instead of creating another footer row.
 */
export function fitSegments(
  segments: readonly Segment[],
  columns: number,
  separator: string,
  pad: number = 0,
): Segment[] {
  const width = Math.max(1, Math.floor(columns));
  const separatorWidth = visibleWidth(separator);
  const fits = (candidate: readonly Segment[]): boolean =>
    segmentsWidth(candidate, separatorWidth, pad) <= width;
  const chosen: Segment[] = [];

  for (const segment of segments) {
    const candidate = [...chosen, segment];
    if (fits(candidate)) {
      chosen.push(segment);
      continue;
    }

    if (segment.sticky === true) {
      while (!fits([...chosen, segment])) {
        let removable = -1;
        for (let index = chosen.length - 1; index >= 0; index -= 1) {
          if (chosen[index]?.sticky !== true) {
            removable = index;
            break;
          }
        }
        if (removable === -1) break;
        chosen.splice(removable, 1);
      }
      if (fits([...chosen, segment])) chosen.push(segment);
      continue;
    }
  }
  // Keep a useful value even when the first segment alone is wider than the
  // terminal; truncateSpans() below makes that single value safe.
  if (chosen.length === 0 && segments[0] !== undefined) chosen.push(segments[0]);
  return chosen;
}

/** Truncate a painted span line without losing the spans that fit before it. */
export function truncateSpans(spans: readonly Span[], columns: number): Span[] {
  const width = Math.max(1, Math.floor(columns));
  if (spans.reduce((acc, span) => acc + visibleWidth(span.text), 0) <= width) {
    return spans.map((span) => ({ ...span }));
  }

  const marker = "…";
  const markerWidth = visibleWidth(marker);
  const textWidth = Math.max(0, width - markerWidth);
  const out: Span[] = [];
  let remaining = textWidth;
  for (const span of spans) {
    if (remaining <= 0) break;
    const spanWidth = visibleWidth(span.text);
    if (spanWidth <= remaining) {
      out.push({ ...span });
      remaining -= spanWidth;
      continue;
    }
    const text = truncateToWidth(span.text, remaining, "");
    if (text !== "") out.push({ ...span, text });
    remaining = 0;
  }

  const source = out.at(-1) ?? spans[0];
  if (source === undefined) return [];
  const { action: _action, ...markerSource } = source;
  return [...out, { ...markerSource, color: "dim", text: marker }];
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
