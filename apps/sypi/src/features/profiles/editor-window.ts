import { useRef, useState } from "react";
import type { DirectWheelEvent } from "sytui";

/**
 * One wheel step: the window moves by `delta` rows, clamped to the list, and the selection follows
 * only when the window leaves it behind.
 */
export function wheelWindow(
  count: number,
  shown: number,
  top: number,
  row: number,
  delta: number,
): { readonly top: number; readonly row: number } {
  const next = Math.max(0, Math.min(count - shown, top + delta));
  return { top: next, row: Math.max(next, Math.min(next + shown - 1, row)) };
}

/**
 * The slice of editor rows on screen. Keys move the window only when the selected row leaves it, so
 * the list does not slide on every key; the wheel moves the window, and the selection follows only
 * when the window leaves it behind.
 */
export function useRowWindow(
  count: number,
  shown: number,
  row: number,
  selectRow: (row: number) => void,
): { readonly start: number; readonly onWheel: (event: DirectWheelEvent) => void } {
  const top = useRef(0);
  // The selection as of the latest wheel step: a burst delivers its steps before any redraw, so the
  // rendered `row` is stale from the second step on.
  const selected = useRef(row);
  const [, redraw] = useState(0);
  selected.current = row;
  top.current = Math.max(0, Math.min(top.current, row, count - shown), row - shown + 1);
  const onWheel = (event: DirectWheelEvent): void => {
    const next = wheelWindow(count, shown, top.current, selected.current, event.deltaRow);
    if (next.top === top.current) return;
    top.current = next.top;
    if (next.row === selected.current) redraw((n) => n + 1);
    else {
      selected.current = next.row;
      selectRow(next.row);
    }
  };
  return { start: top.current, onWheel };
}
