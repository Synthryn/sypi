import { useRef, useSyncExternalStore } from "react";

export interface Store<S> {
  get(): S;
  set(next: S | ((current: S) => S)): void;
  subscribe(listener: () => void): () => void;
}

/** One immutable-state cell; views read it through `useStore`, actions write it through `set`. */
export function createStore<S>(initial: S): Store<S> {
  let state = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    set(next) {
      const value = typeof next === "function" ? (next as (current: S) => S)(state) : next;
      if (Object.is(value, state)) return;
      state = value;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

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
