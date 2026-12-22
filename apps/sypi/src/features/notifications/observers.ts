import type { AppStore } from "../../state/app-state.ts";
import type { Notice } from "./notifier.ts";

/** Listeners kept per app store; `observe` returns the way to stop. */
export function appListeners<T>(): {
  readonly observe: (app: AppStore, listener: (value: T) => void) => () => void;
  readonly announce: (app: AppStore, value: T) => void;
} {
  const listeners = new WeakMap<AppStore, Set<(value: T) => void>>();
  return {
    observe(app, listener) {
      const set = listeners.get(app) ?? new Set<(value: T) => void>();
      listeners.set(app, set);
      set.add(listener);
      return () => void set.delete(listener);
    },
    announce(app, value) {
      for (const listener of listeners.get(app) ?? []) listener(value);
    },
  };
}

/** Hears every notice the client raises, whether or not a channel delivers it. */
export const { observe: observeNotices, announce: announceNotice } = appListeners<Notice>();
