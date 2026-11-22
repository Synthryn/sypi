import {
  isPluginSlotSelections,
  type PluginSelector,
  type PluginSlotSelection,
} from "../../../../../packages/protocol/src/plugin-customization-contract.ts";

export type LayoutAction =
  | "left"
  | "right"
  | "earlier"
  | "later"
  | "remove"
  | "expand"
  | "collapse";

export const sameSelector = (a: PluginSelector, b: PluginSelector): boolean =>
  a.origin === b.origin && a.packageId === b.packageId && a.contributionId === b.contributionId;

type Content = PluginSlotSelection["contents"][number];

/**
 * The layout after one control on `selected`: placing it on a side, moving it within its side,
 * taking it out, or folding it. Presentation only: what a package may do is not touched. Throws
 * when the result would not fit the profile (the caller keeps its draft).
 */
export function changeLayout(
  current: readonly PluginSlotSelection[],
  selected: PluginSelector,
  action: LayoutAction,
): readonly PluginSlotSelection[] {
  const next = current.map((slot) => ({ ...slot, contents: [...slot.contents] }));
  const found = next.flatMap((slot) => slot.contents).find((item) => sameSelector(item, selected));
  if (action === "expand" || action === "collapse") {
    for (const slot of next) {
      slot.contents = slot.contents.map((item) =>
        sameSelector(item, selected) ? { ...item, expanded: action === "expand" } : item,
      );
    }
  } else if (action === "earlier" || action === "later") {
    for (const slot of next) {
      const at = slot.contents.findIndex((item) => sameSelector(item, selected));
      const other = at + (action === "earlier" ? -1 : 1);
      const [a, b] = [slot.contents[at], slot.contents[other]];
      if (at >= 0 && a !== undefined && b !== undefined) {
        slot.contents[at] = b;
        slot.contents[other] = a;
      }
    }
  } else {
    for (const slot of next) {
      slot.contents = slot.contents.filter((item) => !sameSelector(item, selected));
    }
    if (action !== "remove") {
      let slot = next.find((entry) => entry.slot === action);
      if (slot === undefined) {
        slot = { slot: action, contents: [], collapsed: false };
        next.push(slot);
      }
      const placed: Content = {
        origin: selected.origin,
        packageId: selected.packageId,
        contributionId: selected.contributionId,
        ...(found?.expanded === undefined ? {} : { expanded: found.expanded }),
      };
      slot.contents.push(placed);
    }
  }
  const kept = next.filter((slot) => slot.contents.length > 0 || slot.collapsed);
  if (!isPluginSlotSelections(kept)) throw new Error("plugin layout capacity exceeded; draft kept");
  return kept;
}
