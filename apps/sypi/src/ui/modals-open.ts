import { useEffect, useState } from "react";
import { type DirectHandle, useFocusManager } from "@synthryn/sytui";
import type { ActionRegistry } from "../actions/registry.ts";
import { createStore } from "../state/create-store.ts";

/** How many modal sheets are open: toasts keep clear of a sheet's title row and close icon while any is. */
export const modalsOpen = createStore(0);

/** True while a quiet search sheet (the command palette) is open: a card that was already waiting stays under it. */
export const paletteOpen = createStore(false);

/** True while a card floats above the open sheets (an approval): a press on it is not a press on a sheet's scrim, so no sheet closes. */
export const aboveSheets = createStore(false);

/** Holds {@link aboveSheets} true while `raised`. */
export function useRaised(raised: boolean): void {
  useEffect(() => {
    if (!raised) return;
    aboveSheets.set(true);
    return () => aboveSheets.set(false);
  }, [raised]);
}

/** Puts the keys back inside the open sheet; set by the sheet on top (for a card that floated above it and closed). */
export const sheetRefocus: { current: (() => void) | null } = { current: null };

// Module-wide, not per sheet: crossing the narrow/wide breakpoint remounts the open sheet, and a
// sheet that replaces another keeps the first one's opener.
let opener: DirectHandle | null = null;

/** Element id of the composer's field: the keys go there when a sheet opened with nothing focused closes. */
export const COMPOSER_FIELD_ID = "composer-field";

/**
 * Counts the calling sheet as open while it is mounted, and puts focus back on the control that
 * opened the first open sheet when the last one closes (a keyboard user stays in their pane). A
 * resize while the sheet is open can rebuild that control; then the keys go to the composer.
 *
 * Returns the `invokerId` for the sheet's `ModalOverlay`. The terminal moves focus as Escape closes
 * a modal, before this hook's restore runs; a sheet opened with nothing focused would leave keys
 * typed in between with no target, so it names the composer's field as the one to return to.
 */
export function useModalOpen(actions: ActionRegistry): string | undefined {
  const focus = useFocusManager();
  // Before the sheet's own autofocus runs, so this is still the opener.
  if (modalsOpen.get() === 0 && opener === null) opener = focus.getFocused() ?? null;
  const [invoker] = useState(() =>
    modalsOpen.get() === 0 && opener === null ? COMPOSER_FIELD_ID : undefined,
  );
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
  return invoker;
}
