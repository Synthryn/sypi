import { graphemes } from "../../text/graphemes.ts";
const width = (text: string): number => graphemes(text).length;

/** Cells a pressable segment's button adds around its text (`px-1` at each side). */
export const PRESS_PAD = 2;
const span = (item: Placed): number =>
  width(item.text) + (item.action === undefined ? 0 : PRESS_PAD);

/** How a package marks a segment; `neutral` leaves the bar's own colour. */
export type SegmentTone = "neutral" | "accent" | "info" | "success" | "warning" | "danger";

export interface Placed {
  readonly id: string;
  readonly text: string;
  readonly tone?: SegmentTone;
  /** Action id a press on the segment runs; none leaves it plain text. */
  readonly action?: string;
}

/** Cells of one group: its texts and the separators between them. */
function cells(group: readonly Placed[], separator: string): number {
  return (
    group.reduce((sum, item) => sum + span(item), 0) +
    Math.max(0, group.length - 1) * width(separator)
  );
}

/**
 * Whether the centre group can sit in the middle of the bar: both sides then keep the room the
 * wider one needs, and a cell lies between each side and the centre.
 */
export function centres(
  [left = [], center = [], right = []]: readonly (readonly Placed[])[],
  separator: string,
  budget: number,
): boolean {
  return (
    center.length > 0 &&
    2 * Math.max(cells(left, separator), cells(right, separator)) + cells(center, separator) + 2 <=
      budget
  );
}

/**
 * The segments of each group that fit `budget` cells: while the groups (and their separators, and
 * a cell between neighbouring groups) are too wide, the lowest-priority segment goes. Ids missing
 * from `priority` go before any listed one, last position first. Always keeps at least one segment.
 * With `centre`, a centre group counts as too wide until it can sit in the middle of the bar, so
 * the wider side gives way; without it the groups only have to fit side by side.
 */
export function fitSegments(
  groups: readonly (readonly Placed[])[],
  priority: readonly string[],
  separator: string,
  budget: number,
  centre = false,
): Placed[][] {
  const rank = (id: string): number => {
    const at = priority.indexOf(id);
    return at === -1 ? Number.POSITIVE_INFINITY : at;
  };
  const crowded = (all: readonly (readonly Placed[])[]): boolean => {
    if (centre && (all[1]?.length ?? 0) > 0) return !centres(all, separator, budget);
    const used = all.filter((group) => group.length > 0);
    return used.reduce((sum, group) => sum + cells(group, separator), 0) + used.length - 1 > budget;
  };
  let fit = groups.map((group) => [...group]);
  while (fit.reduce((n, group) => n + group.length, 0) > 1 && crowded(fit)) {
    const [left = [], middle = [], right = []] = fit;
    // Around a centred group only it and the wider side make the bar too wide.
    const reach =
      centre && middle.length > 0
        ? [
            ...middle,
            ...(cells(left, separator) >= cells(right, separator) ? left : []),
            ...(cells(right, separator) >= cells(left, separator) ? right : []),
          ]
        : fit.flat();
    const worst = reach.reduce((a, b) => (rank(b.id) >= rank(a.id) ? b : a));
    fit = fit.map((group) => group.filter((item) => item !== worst));
  }
  return fit;
}
