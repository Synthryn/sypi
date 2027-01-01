import { graphemes, cells as width } from "../../text/graphemes.ts";

/** Cells a pressable segment's button adds around its text on a desktop (none: the separator alone spaces segments). */
export const PRESS_PAD = 0;
/** The same on a phone, where the button is a full tap target (two columns at each side). */
export const TOUCH_PRESS_PAD = 4;
/** Cells a leading StatusDot + gap adds to a segment. */
const DOT_PAD = 2;
/** Cells of a context meter and the gap before its percentage, and of the padding a pill adds. */
export const METER_CELLS = 8;
const PILL_PAD = 2;
const span = (item: Placed, pressPad: number): number =>
  (item.cells ?? width(item.text)) +
  (item.action === undefined ? 0 : pressPad) +
  (item.dot === undefined ? 0 : DOT_PAD) +
  (item.meter === undefined ? 0 : (item.meterCells ?? METER_CELLS) + 1) +
  (item.pill === true ? PILL_PAD : 0);

/** The lost connection, said before any segment of the settings. */
export const CONNECTION_ID = "connection";

/** How a package marks a segment; `neutral` leaves the bar's own colour. */
export type SegmentTone = "neutral" | "accent" | "info" | "success" | "warning" | "danger";

export interface PlacedDot {
  readonly tone: "muted" | "accent" | "info" | "success" | "warning" | "danger";
  readonly pulse: boolean;
}

export interface Placed {
  readonly id: string;
  readonly text: string;
  /** Cells the text takes as drawn, when that is not its character count (proportional text). */
  readonly cells?: number;
  readonly tone?: SegmentTone;
  /** Action id a press on the segment runs; none leaves it plain text. */
  readonly action?: string;
  /** A `#rrggbb` text colour that replaces the tone's. */
  readonly color?: string;
  /** A `#rrggbb` fill behind the segment. */
  readonly fill?: string;
  /** Optional leading StatusDot (used for runtime and active run segments). */
  readonly dot?: PlacedDot;
  /** A context meter at this percentage, drawn before the text (the minimal bar). */
  readonly meter?: number;
  /** Cells of that meter, when not {@link METER_CELLS}; it then stands after the text. */
  readonly meterCells?: number;
  /** The text on a filled pill (the minimal bar's model). */
  readonly pill?: boolean;
}

/** What joins segments: its text, or the cells it takes as drawn. */
type Separator = string | number;
const joint = (separator: Separator): number =>
  typeof separator === "number" ? separator : width(separator);

/** Cells between neighbouring groups: a separator's width, and one at least, so they never read as one. */
const between = (separator: Separator): number => Math.max(1, joint(separator));

/** Cells of one group: its texts and the separators between them. */
function cells(group: readonly Placed[], separator: Separator, pressPad: number): number {
  return (
    group.reduce((sum, item) => sum + span(item, pressPad), 0) +
    Math.max(0, group.length - 1) * joint(separator)
  );
}

/**
 * Whether the centre group can sit in the middle of the bar: both sides then keep the room the
 * wider one needs, and a cell lies between each side and the centre.
 */
export function centres(
  [left = [], center = [], right = []]: readonly (readonly Placed[])[],
  separator: Separator,
  budget: number,
  pressPad = PRESS_PAD,
): boolean {
  const of = (group: readonly Placed[]): number => cells(group, separator, pressPad);
  return center.length > 0 && 2 * Math.max(of(left), of(right)) + of(center) + 2 <= budget;
}

/**
 * The segments of each group that fit `budget` cells: while the groups (and their separators, and
 * the cells between neighbouring groups) are too wide, the lowest-priority segment goes. Ids missing
 * from `priority` go before any listed one, last position first. Always keeps at least one segment.
 * With `centre`, a centre group counts as too wide until it can sit in the middle of the bar, so
 * the wider side gives way; without it the groups only have to fit side by side.
 */
export function fitSegments<T extends Placed>(
  groups: readonly (readonly T[])[],
  priority: readonly string[],
  separator: Separator,
  budget: number,
  centre = false,
  pressPad = PRESS_PAD,
): T[][] {
  const of = (group: readonly Placed[]): number => cells(group, separator, pressPad);
  const rank = (id: string): number => {
    if (id === CONNECTION_ID) return -2;
    // The model is the last segment to go, so a phone keeps it.
    if (id === "model") return -1;
    const at = priority.indexOf(id);
    return at === -1 ? Number.POSITIVE_INFINITY : at;
  };
  const crowded = (all: readonly (readonly Placed[])[]): boolean => {
    if (centre && (all[1]?.length ?? 0) > 0) return !centres(all, separator, budget, pressPad);
    const used = all.filter((group) => group.length > 0);
    return (
      used.reduce((sum, group) => sum + of(group), 0) + (used.length - 1) * between(separator) >
      budget
    );
  };
  let fit = groups.map((group) => [...group]);
  while (fit.reduce((n, group) => n + group.length, 0) > 1 && crowded(fit)) {
    const [left = [], middle = [], right = []] = fit;
    // Around a centred group only it and the wider side make the bar too wide.
    const reach =
      centre && middle.length > 0
        ? [
            ...middle,
            ...(of(left) >= of(right) ? left : []),
            ...(of(right) >= of(left) ? right : []),
          ]
        : fit.flat();
    const worst = reach.reduce((a, b) => (rank(b.id) >= rank(a.id) ? b : a));
    fit = fit.map((group) => group.filter((item) => item !== worst));
  }
  return fit;
}

/** `text` cut to `max` cells with `ellipsis` as the last one(s). */
export function clip(text: string, max: number, ellipsis: string): string {
  if (width(text) <= max) return text;
  let room = max - width(ellipsis);
  let kept = "";
  for (const part of graphemes(text)) {
    room -= width(part);
    if (room < 0 && kept !== "") break;
    kept += part;
  }
  return `${kept}${ellipsis}`;
}

/** What a long machine name may not push off the bar. */
const OVER_HOST = ["workspace", "git", "context", "model"];
/** Cells a machine name is cut to before the host segment goes. */
const SHORT_HOST = 8;

/**
 * `fit` over the groups; where that drops the folder, branch, context use or model, the machine name is cut
 * short, and where that is not enough the host segment goes, before any of them does.
 */
export function keepingOverHost<T extends Placed>(
  groups: readonly (readonly T[])[],
  fit: (all: readonly (readonly T[])[]) => T[][],
  hostJoin: string,
  ellipsis: string,
): T[][] {
  const present = OVER_HOST.filter((id) => groups.some((g) => g.some((item) => item.id === id)));
  const kept = (result: readonly (readonly T[])[]): number =>
    present.filter((id) => result.some((g) => g.some((item) => item.id === id))).length;
  const full = fit(groups);
  if (kept(full) === present.length || !groups.some((g) => g.some((item) => item.id === "host")))
    return full;
  const short = fit(
    groups.map((g) =>
      g.map((item) => {
        if (item.id !== "host") return item;
        const [name = "", ...rest] = hostJoin === "" ? [item.text] : item.text.split(hostJoin);
        const { cells: _drawn, ...plain } = item;
        const text = [clip(name, SHORT_HOST, ellipsis), ...rest].join(hostJoin);
        return { ...(plain as T), text };
      }),
    ),
  );
  if (kept(short) === present.length) return short;
  const gone = fit(groups.map((g) => g.filter((item) => item.id !== "host")));
  return kept(gone) > kept(full) ? gone : full;
}
