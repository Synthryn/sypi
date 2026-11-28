import { graphemes } from "../../text/graphemes.ts";
const width = (text: string): number => graphemes(text).length;

/** How a package marks a segment; `neutral` leaves the bar's own colour. */
export type SegmentTone = "neutral" | "info" | "success" | "warning" | "danger";

export interface Placed {
  readonly id: string;
  readonly text: string;
  readonly tone?: SegmentTone;
}

/**
 * The segments that fit `budget` cells: while the two groups (and their separators) are too wide,
 * the lowest-priority segment goes. Ids missing from `priority` go before any listed one, last
 * position first. Always keeps at least one segment.
 */
export function fitSegments(
  left: readonly Placed[],
  right: readonly Placed[],
  priority: readonly string[],
  separator: string,
  budget: number,
): { readonly left: readonly Placed[]; readonly right: readonly Placed[] } {
  const rank = (id: string): number => {
    const at = priority.indexOf(id);
    return at === -1 ? Number.POSITIVE_INFINITY : at;
  };
  const span = (group: readonly Placed[]): number =>
    group.reduce((sum, item) => sum + width(item.text), 0) +
    Math.max(0, group.length - 1) * width(separator);
  let l = left;
  let r = right;
  while (
    l.length + r.length > 1 &&
    span(l) + span(r) + (l.length > 0 && r.length > 0 ? 1 : 0) > budget
  ) {
    const all = [...l, ...r];
    const worst = all.reduce((a, b) => (rank(b.id) >= rank(a.id) ? b : a));
    l = l.filter((item) => item !== worst);
    r = r.filter((item) => item !== worst);
  }
  return { left: l, right: r };
}
