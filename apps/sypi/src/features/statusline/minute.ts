import { useSyncExternalStore } from "react";

const MINUTE = 60_000;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | undefined;

/** The one timer: set only while a subscriber exists, aimed at the next wall-clock minute. */
function arm(): void {
  timer = setTimeout(
    () => {
      timer = undefined;
      if (listeners.size === 0) return;
      arm();
      for (const listener of listeners) listener();
    },
    MINUTE - (Date.now() % MINUTE),
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (timer === undefined) arm();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== undefined) {
      clearTimeout(timer);
      timer = undefined;
    }
  };
}

const never = (): (() => void) => () => undefined;
const minuteOf = (): number => Math.floor(Date.now() / MINUTE);

/**
 * Redraws the caller at each wall-clock minute while `active`. Every caller shares one timer, and
 * with none active there is no timer at all, so an idle screen with no time segment costs nothing.
 * Returns the current minute number, which changes when the tick passes.
 */
export function useMinuteTick(active: boolean): number {
  return useSyncExternalStore(active ? subscribe : never, minuteOf);
}
