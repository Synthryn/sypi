import { useLayoutEffect, useRef, type RefObject } from "react";
import { useFocusManagerRef, type DirectHandle } from "@synthryn/sytui";
import type { ToastHub } from "./hub.ts";

/**
 * Lets `toast.focus` move the keys into this toast, and hands focus back to where it was when the
 * toast goes while still holding it. Spread the result on the element around the toast's buttons.
 */
export function useToastFocus(
  hub: ToastHub,
  key: string,
): {
  readonly ref: RefObject<DirectHandle | null>;
  readonly onFocusWithin: () => void;
  readonly onBlurWithin: () => void;
} {
  const ref = useRef<DirectHandle | null>(null);
  const manager = useFocusManagerRef(ref);
  const within = useRef(false);
  const origin = useRef<DirectHandle | null>(null);
  useLayoutEffect(() => {
    hub.focusers.set(key, () => {
      if (!within.current) origin.current = manager.getFocused();
      // A toast that is one button has nothing inside to walk to.
      if (manager.focusFirst() === null) ref.current?.focus();
    });
    return () => {
      hub.focusers.delete(key);
      // After the commit: the newer SyTUI's region would otherwise move the keys on to the next toast.
      if (within.current) queueMicrotask(() => origin.current?.focus());
    };
  }, [hub, key, manager]);
  return {
    ref,
    onFocusWithin: () => {
      within.current = true;
    },
    onBlurWithin: () => {
      within.current = false;
    },
  };
}
