/** Where a segment sits: in a bar group or nowhere. Order of `GROUPS` is the direction of "next". */
export const GROUPS = ["left", "center", "right", "hidden"] as const;
export type Group = (typeof GROUPS)[number];

export interface Layout {
  readonly left: readonly string[];
  readonly center: readonly string[];
  readonly right: readonly string[];
  readonly hidden: readonly string[];
  /** Every segment, most important first; the status line drops from the end on a narrow terminal. */
  readonly rank: readonly string[];
}

/** The ids a comma-separated setting lists. */
export const parseIds = (text: unknown): string[] =>
  String(text)
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id !== "");

const unique = (ids: readonly string[]): string[] => [...new Set(ids)];

/**
 * The groups the bar shows for these settings. A contributed segment neither group lists sits
 * where `unlisted` sends it; a shipped one left out is hidden.
 */
export function layoutOf(input: {
  readonly left: readonly string[];
  readonly center: readonly string[];
  readonly right: readonly string[];
  readonly priority: readonly string[];
  readonly unlisted: string;
  readonly builtin: readonly string[];
  readonly contributed: readonly string[];
}): Layout {
  const listed = [...input.left, ...input.center, ...input.right];
  const extra = input.contributed.filter((id) => !listed.includes(id));
  const left = unique(input.unlisted === "left" ? [...input.left, ...extra] : input.left);
  const right = unique(input.unlisted === "right" ? [...input.right, ...extra] : input.right);
  const center = unique(input.center);
  const shown = [...left, ...center, ...right];
  const hidden = unique([...input.builtin, ...input.contributed]).filter(
    (id) => !shown.includes(id),
  );
  const all = [...left, ...center, ...right, ...hidden];
  const rank = [
    ...unique(input.priority).filter((id) => all.includes(id)),
    ...all.filter((id) => !input.priority.includes(id)),
  ];
  return { left, center, right, hidden, rank };
}

export const groupOf = (layout: Layout, id: string): Group | undefined =>
  GROUPS.find((group) => layout[group].includes(id));

/** Segment ids in the order the editor lists them: left, right, hidden. */
export const rowsOf = (layout: Layout): string[] => GROUPS.flatMap((group) => layout[group]);

/** The segment one group over: rightward goes in at the start of the next group, leftward at the end. */
export function moveGroup(layout: Layout, id: string, delta: 1 | -1): Layout {
  const from = groupOf(layout, id);
  const to = GROUPS[GROUPS.indexOf(from ?? "hidden") + delta];
  if (from === undefined || to === undefined) return layout;
  const target = layout[to];
  return {
    ...layout,
    [from]: layout[from].filter((other) => other !== id),
    [to]: delta === 1 ? [id, ...target] : [...target, id],
  };
}

function swapped(ids: readonly string[], id: string, delta: number): readonly string[] {
  const at = ids.indexOf(id);
  const to = at + delta;
  if (at === -1 || to < 0 || to >= ids.length) return ids;
  const next = [...ids];
  next[at] = ids[to] ?? id;
  next[to] = id;
  return next;
}

/** The segment one place earlier (-1) or later (1) in its group. */
export function reorder(layout: Layout, id: string, delta: 1 | -1): Layout {
  const group = groupOf(layout, id);
  return group === undefined ? layout : { ...layout, [group]: swapped(layout[group], id, delta) };
}

/** The segment one place more (-1) or less (1) important. */
export const reprioritize = (layout: Layout, id: string, delta: 1 | -1): Layout => ({
  ...layout,
  rank: swapped(layout.rank, id, delta),
});

/** The setting values that draw the layout. */
export const valuesOf = (
  layout: Layout,
): Record<"left" | "center" | "right" | "priority", string> => ({
  left: layout.left.join(","),
  center: layout.center.join(","),
  right: layout.right.join(","),
  priority: layout.rank.join(","),
});
