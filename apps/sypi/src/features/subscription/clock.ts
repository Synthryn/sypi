import { useTicker } from "../ticker.ts";

/**
 * The time at this draw. While `active` the view redraws every `tickMs`, so a countdown that reads
 * it keeps moving; otherwise nothing ticks.
 */
export function useNow(active: boolean, tickMs: number): number {
  useTicker(active, tickMs);
  return Date.now();
}
