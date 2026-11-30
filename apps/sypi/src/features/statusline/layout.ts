import { graphemes } from "../../text/graphemes.ts";
const width = (text: string): number => graphemes(text).length;

/** How a package marks a segment; `neutral` leaves the bar's own colour. */
export type SegmentTone = "neutral" | "accent" | "info" | "success" | "warning" | "danger";

export interface Placed {
  readonly id: string;
  readonly text: string;
  readonly tone?: SegmentTone;
}

/**
 * The segments of each group that fit `budget` cells: while the groups (and their separators, and
 * a cell between neighbouring groups) are too wide, the lowest-priority segment goes. Ids missing
 * from `priority` go before any listed one, last position first. Always keeps at least one segment.
 */
export function fitSegments(
  groups: readonly (readonly Placed[])[],
  priority: readonly string[],
  separator: string,
  budget: number,
): Placed[][] {
  const rank = (id: string): number => {
    const at = priority.indexOf(id);
    return at === -1 ? Number.POSITIVE_INFINITY : at;
  };
  const span = (all: readonly (readonly Placed[])[]): number => {
    const used = all.filter((group) => group.length > 0);
    return (
      used.reduce(
        (sum, group) =>
          sum +
          group.reduce((cells, item) => cells + width(item.text), 0) +
          (group.length - 1) * width(separator),
        0,
      ) +
      used.length -
      1
    );
  };
  let fit = groups.map((group) => [...group]);
  while (fit.reduce((n, group) => n + group.length, 0) > 1 && span(fit) > budget) {
    const worst = fit.flat().reduce((a, b) => (rank(b.id) >= rank(a.id) ? b : a));
    fit = fit.map((group) => group.filter((item) => item !== worst));
  }
  return fit;
}
