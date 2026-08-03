import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { LineBuilder } from "./component.ts";
import { rowBudget } from "./overlay.ts";

/** Standard visible-row budget for scroll regions at the current terminal height. */
export const DEFAULT_SCROLL_BUDGET = rowBudget();

const SCROLLBAR_COLUMNS = 2;
const THUMB = "█";
const TRACK = "░";

export interface ScrollOptions {
  readonly offset?: number;
  readonly budget?: number;
  readonly scrollbar?: boolean;
  readonly cursor?: number;
}

/** Clamp a scroll offset to the last window that contains content. */
export function clampScrollOffset(offset: number, total: number, budget: number): number {
  const normalizedBudget = Math.max(1, Math.floor(budget));
  const maximumOffset = Math.max(0, total - normalizedBudget);
  if (!Number.isFinite(offset)) return 0;
  return Math.min(Math.max(0, Math.floor(offset)), maximumOffset);
}

/** Move the scroll window only far enough to keep the cursor visible. */
export function followCursor(
  offset: number,
  cursor: number,
  total: number,
  budget: number,
): number {
  const normalizedBudget = Math.max(1, Math.floor(budget));
  const normalizedCursor = Math.max(0, Math.min(Math.floor(cursor), Math.max(0, total - 1)));
  let top = Number.isFinite(offset) ? Math.floor(offset) : 0;
  if (normalizedCursor < top) top = normalizedCursor;
  else if (normalizedCursor >= top + normalizedBudget)
    top = normalizedCursor - normalizedBudget + 1;
  return clampScrollOffset(top, total, normalizedBudget);
}

function fitLine(line: string, width: number): string {
  if (width <= 0) return "";
  return visibleWidth(line) <= width ? line : truncateToWidth(line, width, "…");
}

function thumbRange(
  offset: number,
  total: number,
  budget: number,
  slots: number,
): { readonly start: number; readonly size: number } {
  const size = Math.max(1, Math.min(slots, Math.round((slots * budget) / total)));
  const maximumThumb = slots - size;
  const maximumOffset = Math.max(1, total - budget);
  const start = maximumThumb <= 0 ? 0 : Math.round((offset / maximumOffset) * maximumThumb);
  return { start: Math.min(Math.max(0, start), Math.max(0, maximumThumb)), size };
}

function decorateScrollbar(
  lines: readonly string[],
  offset: number,
  total: number,
  budget: number,
  contentWidth: number,
): string[] {
  const thumb = total > budget ? thumbRange(offset, total, budget, lines.length) : undefined;
  return lines.map((line, index) => {
    const padding = " ".repeat(Math.max(0, contentWidth - visibleWidth(line)));
    const bar =
      thumb === undefined
        ? " "
        : index >= thumb.start && index < thumb.start + thumb.size
          ? THUMB
          : TRACK;
    return `${line}${padding} ${bar}`;
  });
}

/** Window a line builder and optionally draw a width-safe scrollbar. */
export function scrollRegion(child: LineBuilder, options: ScrollOptions = {}): LineBuilder {
  const budget = Math.max(1, Math.floor(options.budget ?? DEFAULT_SCROLL_BUDGET));
  const scrollbar = options.scrollbar ?? false;
  return (width) => {
    const contentWidth = scrollbar ? Math.max(1, width - SCROLLBAR_COLUMNS) : width;
    const all = child(contentWidth);
    const total = all.length;
    const offset =
      options.cursor === undefined
        ? clampScrollOffset(options.offset ?? 0, total, budget)
        : followCursor(options.offset ?? 0, options.cursor, total, budget);
    const windowed = all.slice(offset, offset + budget).map((line) => fitLine(line, contentWidth));
    return scrollbar ? decorateScrollbar(windowed, offset, total, budget, contentWidth) : windowed;
  };
}
