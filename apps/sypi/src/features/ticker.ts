import { useEffect, useState } from "react";
import { onFrame } from "../state/frame.ts";
import { useStore } from "../state/store.ts";
import { createStore } from "../state/create-store.ts";

/**
 * A counter that advances every `ms` while `active`, and holds still (no timer at all) otherwise,
 * so an idle screen costs nothing. Steps land on the shared frame (`onFrame`), so animations and
 * streamed text draw together and never exceed the frame rate. Redraws only the calling component.
 */
export function useTicker(active: boolean, ms: number): number {
  const [count] = useState(() => createStore(0));
  useEffect(() => {
    if (!active) return undefined;
    const step = (): void => count.set((current) => current + 1);
    let cancel: (() => void) | undefined;
    const timer = setInterval(() => {
      cancel = onFrame(step);
    }, ms);
    return () => {
      clearInterval(timer);
      cancel?.();
    };
  }, [active, ms, count]);
  return useStore(count, (value) => value);
}
