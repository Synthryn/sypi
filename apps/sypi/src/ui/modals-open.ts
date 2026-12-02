import { useEffect, useRef } from "react";
import { useRenderContext } from "sytui";
import type { ActionRegistry } from "../actions/registry.ts";
import { createStore } from "../state/create-store.ts";

/** How many modal sheets are open: toasts keep clear of a sheet's title row and close icon while any is. */
export const modalsOpen = createStore(0);

/**
 * Counts the calling sheet as open while it is mounted. SyTUI's overlay hands focus back to the
 * control that opened the sheet, so closing leaves it there (a keyboard user stays in their pane).
 * Only when the window was resized meanwhile is that control likely rebuilt and focus lost to the
 * first control, the header's menu button: then the keys go to the composer.
 */
export function useModalOpen(actions: ActionRegistry): void {
  const { columns, rows } = useRenderContext().viewport;
  const size = useRef({ opened: { columns, rows }, now: { columns, rows } }).current;
  size.now = { columns, rows };
  useEffect(() => {
    modalsOpen.set((count) => count + 1);
    return () => {
      modalsOpen.set((count) => count - 1);
      const resized =
        size.now.columns !== size.opened.columns || size.now.rows !== size.opened.rows;
      // After the commit: a sheet that replaces this one has opened by then and keeps its own focus.
      setTimeout(() => {
        if (resized && modalsOpen.get() === 0 && actions.get("composer.focus") !== undefined)
          void actions.run("composer.focus");
      }, 0);
    };
  }, [actions, size]);
}
