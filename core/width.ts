/**
 * jardopi-core/width — width-safety for custom TUI components. Pi's renderer
 * crashes the whole session on any over-wide line, so every component funnels
 * its final lines through `clampLines`, ANSI/wide-char aware.
 */
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

export { truncateToWidth, visibleWidth };

/**
 * Clamp every line to at most `width` columns, appending an ellipsis where
 * cut. A `width` of zero or less is treated as one column.
 */
export function clampLines(lines: readonly string[], width: number): string[] {
  const max = Math.max(1, width);
  return lines.map((line) => (visibleWidth(line) <= max ? line : truncateToWidth(line, max, "…")));
}
