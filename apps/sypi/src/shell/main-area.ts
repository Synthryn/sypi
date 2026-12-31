import { useEffect } from "react";
import type { DirectHandle, DirectLayoutEvent, DirectRect } from "@synthryn/sytui";
import { createStore } from "../state/create-store.ts";

/**
 * Where the shell's main area, which holds the waiting cards, lies on the screen: null while it is
 * not drawn or not measured yet, undefined without a shell.
 */
export const mainArea = createStore<DirectRect | null | undefined>(undefined);

/** The rows the header, the main area and what is in it have: a pane may take the ones below. Undefined until measured. */
export const freeRows = createStore<number | undefined>(undefined);

const main: { handle: DirectHandle | null } = { handle: null };
const ref = (handle: DirectHandle | null): void => {
  main.handle = handle;
  mainArea.set(null);
};
/** An area that is as tall as its content: its shell says itself how many rows there are. */
const FITTED = { ref, onLayoutChange: ({ rect }: DirectLayoutEvent): void => mainArea.set(rect) };
/** An area that has every row a pane leaves. */
const FILLED = {
  ref,
  onLayoutChange: ({ rect }: DirectLayoutEvent): void => {
    mainArea.set(rect);
    freeRows.set(rect.row + rect.height);
  },
};

/** Spread onto the part of a shell that holds the waiting cards: what leaves it is cut or covered. `hidden` while a pane covers all of it. */
export function useMainArea(hidden: boolean, fitted = false): typeof FILLED {
  useEffect(() => {
    // Nothing is measured while it is hidden; it is measured afresh when it comes back.
    if (hidden) mainArea.set(null);
  }, [hidden]);
  return fitted ? FITTED : FILLED;
}

const within = (inner: DirectRect, outer: DirectRect): boolean =>
  inner.row >= outer.row &&
  inner.column >= outer.column &&
  inner.row + inner.height <= outer.row + outer.height &&
  inner.column + inner.width <= outer.column + outer.width;

/** Whether all of `rect` can be seen: in the `window`, and in the main area unless it is `floating` over the page. */
export function inSight(
  rect: DirectRect,
  window: { readonly columns: number; readonly rows: number },
  floating: boolean,
): boolean {
  if (rect.width <= 0 || rect.height <= 0) return false;
  if (!within(rect, { row: 0, column: 0, width: window.columns, height: window.rows }))
    return false;
  const known = mainArea.get();
  if (floating || known === undefined) return true;
  const area = known && main.handle?.getRect();
  return area ? within(rect, area) : false;
}
