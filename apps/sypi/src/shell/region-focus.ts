import { useEffect } from "react";
import { useFocusManagerRef } from "sytui";
import type { ActionResult } from "../actions/registry.ts";
import type { Feature } from "../features/feature.ts";
import { regionRect, regionRef } from "../features/tour/regions.ts";

export const FOCUS_NEXT = "focus.next";
export const FOCUS_PREVIOUS = "focus.previous";

/** The regions F6 walks, in screen order; one that is not drawn or holds nothing focusable is passed over. */
const ORDER = ["sidebarLeft", "transcript", "sidebarRight", "composer"] as const;
type Region = (typeof ORDER)[number];

/** The shell's side of F6: where F6 last put the focus (a click elsewhere is not tracked) and how to enter a region, set while the shell is mounted. */
const shell: { enter: ((region: Region) => boolean) | undefined; at: Region } = {
  enter: undefined,
  at: "composer",
};

/** Gives the shell its way into each region's first focusable element; mount once. */
export function useRegionFocus(runComposerFocus: () => boolean): void {
  const managers: Record<Exclude<Region, "composer">, ReturnType<typeof useFocusManagerRef>> = {
    sidebarLeft: useFocusManagerRef(regionRef("sidebarLeft")),
    transcript: useFocusManagerRef(regionRef("transcript")),
    sidebarRight: useFocusManagerRef(regionRef("sidebarRight")),
  };
  useEffect(() => {
    shell.enter = (region) =>
      region === "composer"
        ? runComposerFocus()
        : regionRect(region) !== null && managers[region].focusFirst() !== null;
    return () => {
      shell.enter = undefined;
    };
  });
}

/** F6 and Shift+F6: focus moves to the next (previous) region that has something to focus. */
export const regionFocusFeature: Feature = {
  id: "region-focus",
  install({ actions }) {
    const step = (delta: 1 | -1) => (): ActionResult => {
      const start = ORDER.indexOf(shell.at);
      for (let hop = 1; hop <= ORDER.length; hop += 1) {
        const region = ORDER[(start + delta * hop + ORDER.length * hop) % ORDER.length];
        if (region !== undefined && shell.enter?.(region) === true) {
          shell.at = region;
          return { ok: true };
        }
      }
      return { ok: false, reason: "nothing to move the focus to" };
    };
    const undo = [
      actions.provide({ id: FOCUS_NEXT, title: "Focus next region", run: step(1) }),
      actions.provide({ id: FOCUS_PREVIOUS, title: "Focus previous region", run: step(-1) }),
    ];
    return () => {
      for (const stop of undo) stop();
    };
  },
};
