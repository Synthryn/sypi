/** How long the last live tok/s stays visible after streaming stops. */
export const TPS_HOLD_MS = 10_000;

/** Keeps the last live tok/s on screen for {@link TPS_HOLD_MS} after the final
 *  sample, so the segment doesn't vanish the instant streaming stops. Feed it
 *  the tracker's current rate (undefined when idle); it replays the last rate
 *  until the hold window lapses, then returns undefined. */
export interface TpsHold {
  value(liveRate: number | undefined, now: number): number | undefined;
}

export function createTpsHold(holdMs: number = TPS_HOLD_MS): TpsHold {
  let lastTps: number | undefined;
  let lastSeenAt = 0;
  return {
    value(liveRate: number | undefined, now: number): number | undefined {
      if (liveRate !== undefined) {
        lastTps = liveRate;
        lastSeenAt = now;
        return liveRate;
      }
      if (lastTps !== undefined && now - lastSeenAt <= holdMs) return lastTps;
      lastTps = undefined;
      return undefined;
    },
  };
}
