import { appListeners } from "./observers.ts";

/** Hears every pane program that ends on its own. */
export const { observe: observePaneExits, announce: announcePaneExit } = appListeners<{
  readonly code: number | null;
}>();
