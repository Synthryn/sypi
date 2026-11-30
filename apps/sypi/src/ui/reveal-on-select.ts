import { useEffect, useRef, type RefObject } from "react";
import type { DirectHandle } from "sytui";

/**
 * Scrolls `body` so the `selected` row is on screen whenever `key` changes, once a frame has placed
 * the row, by only as many rows as it is off. A row taller than `body` lines its top up instead.
 */
export function useRevealOnSelect(
  body: RefObject<DirectHandle | null>,
  selected: RefObject<DirectHandle | null>,
  key: string | undefined,
): void {
  const pending = useRef(true);
  useEffect(() => {
    pending.current = true;
  }, [key]);
  useEffect(() => {
    const box = body.current?.getRect();
    const row = selected.current?.getRect();
    const scrolled = body.current?.getScroll();
    if (!pending.current || !box || !row || !scrolled) return;
    pending.current = false;
    const top = row.row - box.row;
    const overflow = row.row + row.height - (box.row + box.height);
    const delta = top < 0 || row.height > box.height ? top : Math.max(0, overflow);
    if (delta !== 0) body.current?.scrollTo(Math.max(0, scrolled.offset.row + delta));
  });
}
