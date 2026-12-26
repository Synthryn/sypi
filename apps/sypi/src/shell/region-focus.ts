import { useEffect, useRef } from "react";
import { useFocusManager, useFocusManagerRef } from "@synthryn/sytui";
import type { ActionRegistry, ActionResult } from "../actions/registry.ts";
import type { Feature } from "../features/feature.ts";
import { regionRect, regionRef, type TourRegion } from "../features/tour/regions.ts";
import { createStore } from "../state/create-store.ts";
import { modalsOpen } from "../ui/modals-open.ts";

export const FOCUS_NEXT = "focus.next";
export const FOCUS_PREVIOUS = "focus.previous";

/** The regions F6 walks, in screen order; one that is not drawn or holds nothing focusable is passed over. */
const ORDER = ["header", "sidebarLeft", "transcript", "sidebarRight", "composer"] as const;
type Region = (typeof ORDER)[number];

/** The shell's side of F6: where F6 last put the focus (a click elsewhere is not tracked) and how to enter a region, set while the shell is mounted. */
const shell: { enter: ((region: Region) => boolean) | undefined; at: Region } = {
  enter: undefined,
  at: "composer",
};

/**
 * The region F6 (or the user) put the focus in, for the one that shows it (the header lights up).
 * The mark is set when the move is asked for, which paints a frame; the host applies the focus change
 * itself only with the next input, so a move that changed nothing on screen would stay unseen until then.
 */
export const litRegion = createStore<Region | undefined>(undefined);

/**
 * What the shell puts on a region's element: the ref the tour and F6 measure it by, and the note of
 * where focus is, taken from the focus itself (a click or Tab into the region counts, not only F6).
 * Only F6 lights a region: a click already shows where it landed, and lighting the header for the
 * moment a header button holds focus would flash it.
 */
export const regionProps = (region: TourRegion) => ({
  ref: regionRef(region),
  onFocusWithin: () => {
    if ((ORDER as readonly TourRegion[]).includes(region)) shell.at = region as Region;
  },
  // Only the region that is still marked clears the mark: a move to the next region marked it first.
  onBlurWithin: () => {
    if (litRegion.get() === region) litRegion.set(undefined);
  },
});

/** Gives the shell its way into each region's first focusable element; mount once. */
export function useRegionFocus(runComposerFocus: () => boolean): void {
  const managers: Record<Exclude<Region, "composer">, ReturnType<typeof useFocusManagerRef>> = {
    header: useFocusManagerRef(regionRef("header")),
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

/** A resize can take the field that had the keys off the screen: with nothing focused and no sheet open, they go back to the composer. */
export function useFocusAfterResize(
  enabled: boolean,
  columns: number,
  rows: number,
  actions: ActionRegistry,
): void {
  const focus = useFocusManager();
  const size = useRef(`${columns}x${rows}`);
  useEffect(() => {
    const next = `${columns}x${rows}`;
    if (size.current === next) return;
    size.current = next;
    if (!enabled) return;
    // After the commit that lays the window out afresh: a card that takes the keys has them by then.
    // Not cleared on a re-render: the resize itself causes one, and the size is already noted.
    setTimeout(() => {
      const held = focus.getFocused();
      if (modalsOpen.get() === 0 && (held === null || held.getRect() === null))
        void actions.get("composer.focus")?.run();
    }, 0);
  }, [enabled, columns, rows, actions, focus]);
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
          litRegion.set(region);
          return { ok: true };
        }
      }
      return { ok: false, reason: "nothing to move the focus to" };
    };
    const undo = [
      actions.provide({
        id: FOCUS_NEXT,
        run: step(1),
      }),
      actions.provide({
        id: FOCUS_PREVIOUS,
        run: step(-1),
      }),
    ];
    return () => {
      for (const stop of undo) stop();
    };
  },
};
