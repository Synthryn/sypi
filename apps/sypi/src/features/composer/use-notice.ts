import { useEffect, useState } from "react";

/** A line of text under the composer that clears itself after `durationMs`, like a toast; a new one restarts the wait. */
export function useToastedNotice(
  durationMs: number,
): readonly [string | undefined, (notice: string | undefined) => void] {
  const [notice, setNotice] = useState<string | undefined>(undefined);
  useEffect(() => {
    if (notice === undefined) return undefined;
    const timer = setTimeout(() => setNotice(undefined), durationMs);
    return () => clearTimeout(timer);
  }, [notice, durationMs]);
  return [notice, setNotice];
}
