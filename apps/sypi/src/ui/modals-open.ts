import { useEffect } from "react";
import type { ActionRegistry } from "../actions/registry.ts";
import { createStore } from "../state/create-store.ts";

/** How many modal sheets are open: toasts keep clear of a sheet's title row and close icon while any is. */
export const modalsOpen = createStore(0);

/**
 * Counts the calling sheet as open while it is mounted. When the last sheet has gone the keys go
 * back to the composer: the node the overlay would restore may be gone (a resize rebuilds the
 * composer), and focus would otherwise fall to the first control, the header's menu button.
 */
export function useModalOpen(actions: ActionRegistry): void {
  useEffect(() => {
    modalsOpen.set((count) => count + 1);
    return () => {
      modalsOpen.set((count) => count - 1);
      // After the commit: a sheet that replaces this one has opened by then and keeps its own focus.
      setTimeout(() => {
        if (modalsOpen.get() === 0 && actions.get("composer.focus") !== undefined)
          void actions.run("composer.focus");
      }, 0);
    };
  }, [actions]);
}
