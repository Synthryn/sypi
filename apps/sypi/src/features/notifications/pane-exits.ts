import type { AppStore } from "../../state/app-state.ts";

const listeners = new WeakMap<AppStore, Set<(exit: { readonly code: number | null }) => void>>();

/** Hears every pane program that ends on its own; returns the way to stop. */
export function observePaneExits(
  app: AppStore,
  listener: (exit: { readonly code: number | null }) => void,
): () => void {
  const set = listeners.get(app) ?? new Set<(exit: { readonly code: number | null }) => void>();
  listeners.set(app, set);
  set.add(listener);
  return () => void set.delete(listener);
}

export function announcePaneExit(app: AppStore, exit: { readonly code: number | null }): void {
  for (const listener of listeners.get(app) ?? []) listener(exit);
}
