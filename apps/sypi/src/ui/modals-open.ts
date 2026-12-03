import { useEffect } from "react";
import { type DirectHandle, useFocusManager } from "sytui";
import type { ActionRegistry } from "../actions/registry.ts";
import { createStore } from "../state/create-store.ts";

/** How many modal sheets are open: toasts keep clear of a sheet's title row and close icon while any is. */
export const modalsOpen = createStore(0);

/** True while a card floats above the open sheets (an approval): a press on it is not a press on a sheet's scrim, so no sheet closes. */
export const aboveSheets = createStore(false);

/** Puts the keys back inside the open sheet; set by the sheet on top (for a card that floated above it and closed). */
export const sheetRefocus: { current: (() => void) | null } = { current: null };

// Module-wide, not per sheet: crossing the narrow/wide breakpoint remounts the open sheet, and a
// sheet that replaces another keeps the first one's opener.
let opener: DirectHandle | null = null;

/**
 * Counts the calling sheet as open while it is mounted, and puts focus back on the control that
 * opened the first open sheet when the last one closes (a keyboard user stays in their pane). A
 * resize while the sheet is open can rebuild that control; then the keys go to the composer.
 */
export function useModalOpen(actions: ActionRegistry): void {
  const focus = useFocusManager();
  // Before the sheet's own autofocus runs, so this is still the opener.
  if (modalsOpen.get() === 0 && opener === null) opener = focus.getFocused();
  useEffect(() => {
    modalsOpen.set((count) => count + 1);
    return () => {
      modalsOpen.set((count) => count - 1);
      // After the commit: a sheet that replaces this one has opened by then and keeps its own focus.
      setTimeout(() => {
        if (modalsOpen.get() !== 0) return;
        const target = opener;
        opener = null;
        if (target !== null && target.getRect() !== null) target.focus();
        // A handle rebuilt by a resize can still report a rect yet no longer take focus.
        if (target !== null && focus.getFocused()?.id === target.id) return;
        if (actions.get("composer.focus") !== undefined) void actions.run("composer.focus");
      }, 0);
    };
  }, [actions, focus]);
}
