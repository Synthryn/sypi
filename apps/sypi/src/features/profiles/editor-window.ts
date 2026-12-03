import { useRef, useState } from "react";
import type { DirectWheelEvent } from "sytui";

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
  const [, redraw] = useState(0);
  top.current = Math.max(0, Math.min(top.current, row, count - shown), row - shown + 1);
  const onWheel = (event: DirectWheelEvent): void => {
    const next = Math.max(0, Math.min(count - shown, top.current + event.deltaRow));
    if (next === top.current) return;
    top.current = next;
    const kept = Math.max(next, Math.min(next + shown - 1, row));
    if (kept === row) redraw((n) => n + 1);
    else selectRow(kept);
  };
  return { start: top.current, onWheel };
}
