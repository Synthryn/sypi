import { createContext, useMemo, useRef } from "react";
import type { DirectHandle } from "@synthryn/sytui";

/** Gives a page's key field the focus back, so keys keep working after a click on a button. */
export const Refocus = createContext<() => void>(() => undefined);

/**
 * Focuses a page's key field without scrolling to it: a click further down must not move the page.
 * A SyTUI without the option ignores it.
 */
export function focusInPlace(target: DirectHandle | null): void {
  const field: { focus(options?: { readonly preventScroll?: boolean }): void } | null = target;
  field?.focus({ preventScroll: true });
}

/** Scrolls a scrolling page so a button that just took the focus (Tab) is on screen. */
export const Reveal = createContext<(target: DirectHandle) => void>(() => undefined);

/** What a page's text field does on Escape: close the page. A field outside a page has none. */
export const Leave = createContext<(() => void) | undefined>(undefined);

/**
 * Props for a box of text and controls on a page: a press on its text gives the keys back to the page.
 * A press on a control inside has focused it by now (the host syncs focus before pointer events) and
 * keeps it. A pointer handler, not onClick: a pressable box is a focus target, so Up or Down would
 * stop on it.
 */
export function useTextPress(refocus: () => void): {
  readonly onFocusWithin: () => void;
  readonly onBlurWithin: () => void;
  readonly onPointerDown: () => void;
} {
  // Whether focus is inside the box, from its focus-within events.
  const holds = useRef(false);
  return useMemo(
    () => ({
      onFocusWithin: () => (holds.current = true),
      onBlurWithin: () => (holds.current = false),
      onPointerDown: () => {
        if (!holds.current) refocus();
      },
    }),
    [refocus],
  );
}
