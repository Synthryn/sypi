/**
 * jardopi-core/width — width-safety for custom TUI components.
 *
 * Pi's renderer throws an uncaughtException — killing the whole session — the
 * instant a custom component's `render(width)` returns any line wider than the
 * terminal. Every jardopi component funnels its final lines through
 * `clampLines` as the last step, so an over-wide line degrades to a truncated
 * one instead of a crash. Truncation is ANSI/wide-char aware (via pi-tui), so
 * colour escapes are never cut mid-sequence and emoji count as two columns —
 * the off-by-one miscount class that crashed the statusline.
 */
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export { truncateToWidth, visibleWidth };

/**
 * Clamp every line to at most `width` columns, appending an ellipsis where a
 * line is cut. Lines already within width are returned untouched. A `width` of
 * zero or less is treated as one column.
 */
export function clampLines(lines: readonly string[], width: number): string[] {
  const max = Math.max(1, width);
  return lines.map((line) => (visibleWidth(line) <= max ? line : truncateToWidth(line, max, "…")));
}
