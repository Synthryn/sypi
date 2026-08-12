import { visibleWidth } from "@synthryn/sypi-tui";

const LEGEND_SEPARATOR = " · ";

/** Wrap the active picker legend without hiding any of its key bindings. */
export function wrapLegend(segments: readonly string[], width: number): string[] {
  const limit = Math.max(1, width);
  const lines: string[] = [];
  let current = "";
  for (const segment of segments) {
    if (current === "") {
      current = segment;
      continue;
    }
    const candidate = `${current}${LEGEND_SEPARATOR}${segment}`;
    if (visibleWidth(candidate) > limit) {
      lines.push(current);
      current = segment;
    } else current = candidate;
  }
  if (current !== "") lines.push(current);
  return lines;
}
