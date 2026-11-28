import { useEffect, useState } from "react";

/**
 * A counter that advances every `ms` while `active`, and holds still (no timer at all) otherwise,
 * so an idle screen costs nothing. Redraws only the component that calls it.
 */
export function useTicker(active: boolean, ms: number): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    if (!active) return undefined;
    const timer = setInterval(() => setCount((current) => current + 1), ms);
    return () => clearInterval(timer);
  }, [active, ms]);
  return count;
}
