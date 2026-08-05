/**
 * sypi-statusline/hud-layout — the segment registry and the width math over it:
 * the default id order per line, the profile whitelist walk, drop-until-it-fits
 * degradation, and the two join idioms (hard chip cells on line 1, soft ` · `
 * separators on line 2). Knows segment widths, never segment contents.
 */
import { createSegmentBar, visibleWidth } from "../../../extension-api.ts";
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

/** Drops non-sticky segments right-to-left until the joined line fits
 *  `columns`; sticky segments stay even when they still overflow. */
export function fitLine(
  segments: readonly Segment[],
  columns: number,
  separator: string,
  pad: number = 0,
): Segment[] {
  const segmentBar = createSegmentBar({ separator });
  const bySpec = new Map<object, Segment>();
  for (const segment of segments) {
    const spec = {
      text: " ".repeat(segmentWidth(segment) + pad),
      priority: 0,
      ...(segment.sticky === true ? { sticky: true } : {}),
    };
    bySpec.set(spec, segment);
    segmentBar.register(() => spec);
  }
  const kept: Segment[] = [];
  for (const spec of segmentBar.fit(columns)) {
    const segment = bySpec.get(spec);
    if (segment !== undefined) kept.push(segment);
  }
  return kept;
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

/** Line-1 cell ids in default survival order (left → right). */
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

/** Line-2 soft segment ids in default order (left → right). */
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
