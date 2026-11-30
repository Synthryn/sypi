import { useEffect, useRef, useState } from "react";
import { onFrame } from "../../state/frame.ts";

/** Cells of a `cells`-wide bar still lit after `elapsed` of `total` ms: full at 0, empty at the end. */
export const cellsLeft = (elapsed: number, total: number, cells: number): number =>
  total <= 0 ? 0 : Math.max(0, Math.min(cells, Math.ceil(cells * (1 - elapsed / total))));

/**
 * Cells left of a toast's time bar, counting `totalMs` down one frame at a time while not
 * `paused` (a hovered toast keeps its place). It redraws only when a cell goes out, and nothing
 * is scheduled for a toast that does not time out (`totalMs` 0) or `off`.
 */
export function useCountdown(
  totalMs: number,
  cells: number,
  paused: boolean,
  off: boolean,
): number {
  const [left, setLeft] = useState(cells);
  // Read once per start: resuming must not restart on every cell.
  const lit = useRef(left);
  useEffect(() => {
    lit.current = left;
  });
  useEffect(() => {
    if (off || totalMs <= 0 || paused) return undefined;
    // Resumes from the cells already out: elapsed time is rebuilt from them.
    let elapsed = totalMs * (1 - lit.current / cells);
    let last = performance.now();
    let cancel = (): void => undefined;
    const step = (): void => {
      const now = performance.now();
      elapsed += now - last;
      last = now;
      setLeft(cellsLeft(elapsed, totalMs, cells));
      if (elapsed < totalMs) cancel = onFrame(step);
    };
    cancel = onFrame(step);
    return () => cancel();
  }, [totalMs, cells, paused, off]);
  return off ? cells : left;
}
