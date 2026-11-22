import { useEffect, useState } from "react";

/**
 * The time at this draw. While `active` the view redraws every `tickMs`, so a countdown that reads
 * it keeps moving; otherwise nothing ticks.
 */
export function useNow(active: boolean, tickMs: number): number {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => tick((count) => count + 1), tickMs);
    return () => clearInterval(timer);
  }, [active, tickMs]);
  return Date.now();
}
