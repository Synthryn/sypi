/**
 * jardopi-core/tui/scroll — windowed scroll region (components tier).
 *
 * The one primitive behind every paginated surface: given a child that renders
 * more lines than fit, `scrollRegion` shows a `budget`-tall window at a clamped
 * `offset`, optionally with a scrollbar column drawn down the right edge. It
 * retires the 39 hand-rolled `slice(offset, offset + max)` sites and the
 * `BOARD_MAX_VISIBLE` juggling — that constant is simply this region's default
 * budget. The offset is the caller's state (a key handler bumps it and re-mounts);
 * `clampScrollOffset` is the shared bounds check so a stored offset can never
 * scroll past the content or below zero.
 */
import { visibleWidth } from "@earendil-works/pi-tui";
import { rowBudget } from "./board.ts";
import type { LineBuilder } from "./layout.ts";

/**
 * Standard visible-row budget for anchored boards and scroll regions, derived
 * from the terminal height via {@link rowBudget} (feature-detected; 12 when the
 * row count is unknown, e.g. a non-TTY host or the test runner). A short phone
 * viewport gets a window that fits its rows instead of a fixed 12 that overflows.
 */
export const DEFAULT_SCROLL_BUDGET = rowBudget();

/** Columns the scrollbar reserves at the right edge (one gap + one bar). */
const SCROLLBAR_COLUMNS = 2;

/** Filled thumb / empty track glyphs for the scrollbar column. */
const THUMB = "█";
const TRACK = "░";

export interface ScrollOptions {
  /** Desired top row; clamped to the content. Defaults to 0. */
  readonly offset?: number;
  /** Maximum visible rows. Defaults to `DEFAULT_SCROLL_BUDGET` (12). */
  readonly budget?: number;
  /** Draw a scrollbar column at the right edge when the content overflows. */
  readonly scrollbar?: boolean;
  /**
   * Cursor-follow: keep this row inside the window. When set, `offset` is nudged
   * the minimum distance so the cursor stays visible (a selected board row never
   * scrolls out from under the highlight).
   */
  readonly cursor?: number;
}

/**
 * Clamp a desired scroll `offset` to `[0, max(0, total - budget)]`, flooring
 * fractional or non-finite inputs to a valid top row. The single bounds check
 * every scroll site shares — a stored offset survives content shrinking without
 * scrolling into empty space.
 */
export function clampScrollOffset(offset: number, total: number, budget: number): number {
  const b = Math.max(1, Math.floor(budget));
  const maxOffset = Math.max(0, total - b);
  if (!Number.isFinite(offset)) return 0;
  return Math.min(Math.max(0, Math.floor(offset)), maxOffset);
}

/**
 * Shift `offset` the minimum distance so `cursor` sits inside the `budget`-tall
 * window, then clamp: a cursor above the window pulls the top up to it, one below
 * pulls the top down so the cursor is the last visible row. The bounds check
 * behind cursor-follow scrolling — the highlighted row is always on screen.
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
 * Wrap `child` in a windowed scroll region. The child renders at the content
 * width (the full width, or two columns narrower when a scrollbar is drawn),
 * and only the `budget` rows from the clamped `offset` are emitted. With
 * `scrollbar` on, an overflowing region gets a thumb column sized and
 * positioned to the window; a non-overflowing region keeps the reserved column
 * blank so the layout never reflows as content grows.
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
    const windowed = all.slice(offset, offset + budget);
    if (!scrollbar) return windowed;
    return decorateScrollbar(windowed, offset, total, budget, contentWidth);
  };
}

/** The thumb's [start, start+size) row range within `slots` visible rows. */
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

/** Append the scrollbar column to each windowed line, padded to the content width. */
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
