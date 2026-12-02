import { useEffect } from "react";
import { createStore } from "../state/create-store.ts";

/** How many modal sheets are open: toasts keep clear of a sheet's title row and close icon while any is. */
export const modalsOpen = createStore(0);

/** Counts the calling sheet as open while it is mounted. */
export function useModalOpen(): void {
  useEffect(() => {
    modalsOpen.set((count) => count + 1);
    return () => modalsOpen.set((count) => count - 1);
  }, []);
}
