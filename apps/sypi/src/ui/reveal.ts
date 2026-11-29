import { useEnvironment } from "../theme/context.tsx";
import { durationMs, useTransition } from "./motion.ts";

/** Rows a reveal grows through before it lets the content take its own height. */
const REVEAL_ROWS = 14;

export interface Reveal {
  /** Whether the content is drawn at all (it stays while it closes). */
  readonly mounted: boolean;
  /** Row limit while the move plays; undefined at rest. */
  readonly limit: number | undefined;
}

/** What a move at `p` (0-1) shows when the target is `open`. Pure, so the states are testable. */
export function revealAt(open: boolean, p: number): Reveal {
  const resting = open ? p >= 1 : p <= 0;
  return {
    mounted: open || p > 0,
    limit: resting ? undefined : Math.max(1, Math.round(p * REVEAL_ROWS)),
  };
}

/**
 * Open/close with a short height animation, frame by frame. A view that starts open (or with
 * `animate` false, or under reduced motion) is simply at rest. The first draw never animates.
 */
export function useReveal(open: boolean, animate: boolean): Reveal {
  const { theme, config } = useEnvironment();
  const ms = animate ? durationMs(theme, config, "micro") : 0;
  const p = useTransition(open ? 1 : 0, ms, open ? "out" : "in");
  // No motion: follow the target in the same draw instead of a frame behind it.
  return revealAt(open, ms <= 0 ? (open ? 1 : 0) : p);
}
