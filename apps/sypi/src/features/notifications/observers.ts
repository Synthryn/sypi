import type { AppStore } from "../../state/app-state.ts";
import type { Notice } from "./notifier.ts";

const listeners = new WeakMap<AppStore, Set<(notice: Notice) => void>>();

/** Hears every notice the client raises, whether or not a channel delivers it; returns the way to stop. */
export function observeNotices(app: AppStore, listener: (notice: Notice) => void): () => void {
  const set = listeners.get(app) ?? new Set<(notice: Notice) => void>();
  listeners.set(app, set);
  set.add(listener);
  return () => void set.delete(listener);
}

export function announceNotice(app: AppStore, notice: Notice): void {
  for (const listener of listeners.get(app) ?? []) listener(notice);
}
