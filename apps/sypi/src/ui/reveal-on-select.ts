import { createContext, useContext, useEffect, useRef, type RefObject } from "react";
import type { DirectHandle } from "sytui";

/**
 * Scrolls `body` so the `selected` row is on screen whenever `key` changes to a value, once a frame
 * has placed the row, by only as many rows as it is off. A row taller than `body` lines its top up instead.
 */
export function useRevealOnSelect(
  body: RefObject<DirectHandle | null>,
  selected: RefObject<DirectHandle | null>,
  key: string | undefined,
): void {
  // Nothing selected (key undefined) reveals nothing: an unselected row must not scroll itself on mount.
  const pending = useRef(key !== undefined);
  useEffect(() => {
    pending.current = key !== undefined;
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

/** The scrolling box a list's rows sit in (a sheet's content), for rows that keep themselves in view. */
export const ListScroller = createContext<RefObject<DirectHandle | null> | null>(null);

/**
 * A row's handle that scrolls the enclosing `ListScroller` to the row each time it becomes the
 * `selected` one, so arrow keys steering a list from its search box never move the highlight off
 * screen.
 */
export function useRevealSelf(selected: boolean): RefObject<DirectHandle | null> {
  const self = useRef<DirectHandle>(null);
  const none = useRef<DirectHandle>(null);
  useRevealOnSelect(useContext(ListScroller) ?? none, self, selected ? "selected" : undefined);
  return self;
}
