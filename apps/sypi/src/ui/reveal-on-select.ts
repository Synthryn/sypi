import { useLayoutEffect, useRef, type RefObject } from "react";
import type { DirectHandle } from "@synthryn/sytui";

/**
 * Scrolls the row `selected` into view in its nearest scrolling ancestor whenever `key` changes to a
 * value, by only as many rows as it is off. Nothing selected (key undefined) reveals nothing: an
 * unselected row must not scroll itself on mount.
 */
export function useRevealOnSelect(
  selected: RefObject<DirectHandle | null>,
  key: string | undefined,
): void {
  useLayoutEffect(() => {
    if (key !== undefined) selected.current?.scrollIntoView({ block: "nearest" });
  }, [selected, key]);
}

/** A row's handle that keeps the row in view each time it becomes the `selected` one. */
export function useRevealSelf(selected: boolean): RefObject<DirectHandle | null> {
  const self = useRef<DirectHandle>(null);
  useRevealOnSelect(self, selected ? "selected" : undefined);
  return self;
}
