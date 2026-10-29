import {
  isPluginSlotSelections,
  type PluginSelector,
  type PluginSlotSelection,
} from "../../../../packages/protocol/src/plugin-customization-contract.ts";

export type LayoutPreferenceAction =
  | "left"
  | "right"
  | "earlier"
  | "later"
  | "remove"
  | "expand"
  | "collapse";

export function sameLayoutSelector(left: PluginSelector, right: PluginSelector): boolean {
  return (
    left.origin === right.origin &&
    left.packageId === right.packageId &&
    left.contributionId === right.contributionId
  );
}

/** Changes presentation preferences only; registration and execution authority remain with the host. */
export function changeLayoutPreference(
  current: readonly PluginSlotSelection[],
  selected: PluginSelector,
  action: LayoutPreferenceAction,
): readonly PluginSlotSelection[] {
  const next = current.map((slot) => ({ ...slot, contents: [...slot.contents] }));
  if (action === "expand" || action === "collapse") {
    for (const slot of next)
      slot.contents = slot.contents.map((item) =>
        sameLayoutSelector(item, selected) ? { ...item, expanded: action === "expand" } : item,
      );
  } else if (action === "earlier" || action === "later") {
    for (const slot of next) {
      const index = slot.contents.findIndex((item) => sameLayoutSelector(item, selected));
      if (index < 0) continue;
      const target = index + (action === "earlier" ? -1 : 1);
      const neighbor = slot.contents[target];
      const item = slot.contents[index];
      if (neighbor && item) {
        slot.contents[index] = neighbor;
        slot.contents[target] = item;
      }
    }
  } else {
    const previous = next
      .flatMap((slot) => slot.contents)
      .find((item) => sameLayoutSelector(item, selected));
    for (const slot of next)
      slot.contents = slot.contents.filter((item) => !sameLayoutSelector(item, selected));
    if (action !== "remove") {
      let slot = next.find((entry) => entry.slot === action);
      if (!slot) {
        slot = { slot: action, contents: [], collapsed: false };
        next.push(slot);
      }
      slot.contents.push({
        origin: selected.origin,
        packageId: selected.packageId,
        contributionId: selected.contributionId,
        ...(previous?.expanded === undefined ? {} : { expanded: previous.expanded }),
      });
    }
  }
  if (!isPluginSlotSelections(next)) throw new Error("Plugin layout capacity exceeded; draft kept");
  return next;
}
