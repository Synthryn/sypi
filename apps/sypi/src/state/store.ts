import { useRef, useSyncExternalStore } from "react";
import type { Store } from "./create-store.ts";

export { createStore, type Store } from "./create-store.ts";

/** Subscribe to a slice; `equal` keeps the previous result when a recomputed slice is equivalent. */
export function useStore<S, T>(
  store: Store<S>,
  select: (state: S) => T,
  equal: (a: T, b: T) => boolean = Object.is,
): T {
  const last = useRef<{ readonly value: T } | undefined>(undefined);
  return useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => {
      const value = select(store.get());
      if (last.current !== undefined && equal(last.current.value, value)) {
        return last.current.value;
      }
      last.current = { value };
      return value;
    },
  );
}
