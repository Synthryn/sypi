import { visibleWidth } from "@synthryn/sypi-tui";
import { rowBudget } from "./board.ts";
import { fitLine, type LineBuilder } from "./layout.ts";

/**
 * Standard visible-row budget for anchored boards and scroll regions, derived
 * from the terminal height via {@link rowBudget} (12 when unknown).
 */
export const DEFAULT_SCROLL_BUDGET = rowBudget();

/** Columns the scrollbar reserves at the right edge (one gap + one bar). */
const SCROLLBAR_COLUMNS = 2;

const THUMB = "█";
const TRACK = "░";

export interface ScrollOptions {
  /** Desired top row; clamped to the content. Defaults to 0. */
  readonly offset?: number;
  /** Maximum visible rows. Defaults to `DEFAULT_SCROLL_BUDGET` (12). */
  readonly budget?: number;
  /** Draw a scrollbar column at the right edge when the content overflows. */
  readonly scrollbar?: boolean;
  /** Cursor-follow: keep this row inside the window (a selected row never scrolls off). */
  readonly cursor?: number;
}

/**
 * Clamp a desired scroll `offset` to `[0, max(0, total - budget)]`, so a
 * stored offset survives content shrinking without scrolling into empty space.
 */
export function clampScrollOffset(offset: number, total: number, budget: number): number {
  const b = Math.max(1, Math.floor(budget));
  const maxOffset = Math.max(0, total - b);
  if (!Number.isFinite(offset)) return 0;
  return Math.min(Math.max(0, Math.floor(offset)), maxOffset);
}

/**
 * Shift `offset` the minimum distance so `cursor` sits inside the `budget`-
 * tall window, then clamp — the highlighted row is always on screen.
 */
export function followCursor(
  offset: number,
  cursor: number,
  total: number,
  budget: number,
): number {
  const b = Math.max(1, Math.floor(budget));
  const cur = Math.max(0, Math.min(Math.floor(cursor), Math.max(0, total - 1)));
  let top = Number.isFinite(offset) ? Math.floor(offset) : 0;
  if (cur < top) top = cur;
  else if (cur >= top + b) top = cur - b + 1;
  return clampScrollOffset(top, total, b);
}

/**
 * Wrap `child` in a windowed scroll region: only the `budget` rows from the
 * clamped `offset` are emitted. With `scrollbar` on, an overflowing region
 * gets a sized thumb column; a non-overflowing one keeps it blank.
 */
export function scrollRegion(child: LineBuilder, options: ScrollOptions = {}): LineBuilder {
  const budget = Math.max(1, Math.floor(options.budget ?? DEFAULT_SCROLL_BUDGET));
  const scrollbar = options.scrollbar ?? false;
  return (width) => {
    const contentWidth = scrollbar ? Math.max(1, width - SCROLLBAR_COLUMNS) : width;
    const all = child(contentWidth);
    const total = all.length;
    const offset =
      options.cursor !== undefined
        ? followCursor(options.offset ?? 0, options.cursor, total, budget)
        : clampScrollOffset(options.offset ?? 0, total, budget);
    // Fit here as well as in the child: the scrollbar is a column, and a row
    // that over-runs the content width would push it off the right edge.
    const windowed = all.slice(offset, offset + budget).map((line) => fitLine(line, contentWidth));
    if (!scrollbar) return windowed;
    return decorateScrollbar(windowed, offset, total, budget, contentWidth);
  };
}

function thumbRange(
  offset: number,
  total: number,
  budget: number,
  slots: number,
): {
  start: number;
  size: number;
} {
  const size = Math.max(1, Math.min(slots, Math.round((slots * budget) / total)));
  const maxThumb = slots - size;
  const maxOffset = Math.max(1, total - budget);
  const start = maxThumb <= 0 ? 0 : Math.round((offset / maxOffset) * maxThumb);
  return { start: Math.min(Math.max(0, start), Math.max(0, maxThumb)), size };
}

function decorateScrollbar(
  lines: readonly string[],
  offset: number,
  total: number,
  budget: number,
  contentWidth: number,
): string[] {
  const overflow = total > budget;
  const thumb = overflow ? thumbRange(offset, total, budget, lines.length) : undefined;
  return lines.map((line, i) => {
    const pad = " ".repeat(Math.max(0, contentWidth - visibleWidth(line)));
    const bar =
      thumb === undefined ? " " : i >= thumb.start && i < thumb.start + thumb.size ? THUMB : TRACK;
    return `${line}${pad} ${bar}`;
  });
}
