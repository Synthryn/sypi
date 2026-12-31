import { useEffect } from "react";
import type { DirectHandle, DirectLayoutEvent, DirectRect } from "@synthryn/sytui";
import { createStore } from "../state/create-store.ts";

/** The row under the shell's main area: a pane may lie below it. Undefined until it was laid out. */
export const mainBottom = createStore<number | undefined>(undefined);

const main: { handle: DirectHandle | null } = { handle: null };
const MEASURED = {
  ref: (handle: DirectHandle | null): void => void (main.handle = handle),
  onLayoutChange: ({ rect }: DirectLayoutEvent): void => mainBottom.set(rect.row + rect.height),
};

/** Spread onto the part of a shell that holds the waiting cards: what leaves it is cut or covered. */
export function useMainArea(): typeof MEASURED {
  useEffect(() => () => mainBottom.set(undefined), []);
  return MEASURED;
}

/** Whether all rows of `rect` can be seen in a window of `rows`, and in the main area unless it is `floating` over the page. */
export function inSight(rect: DirectRect, rows: number, floating: boolean): boolean {
  const end = rect.row + rect.height;
  if (rect.height <= 0 || rect.row < 0 || end > rows) return false;
  if (floating || main.handle === null) return true;
  const area = main.handle.getRect();
  return area !== null && rect.row >= area.row && end <= area.row + area.height;
}
