import type { VirtualFeedHandle } from "sytui";
import { onFrame } from "../../state/frame.ts";
import { curve } from "../../ui/motion.ts";

/**
 * Messages that arrived while the feed was scrolled away from the live end: `total` now against
 * `atLeave`, how many there were when the end was last in view. Never negative (a shrinking list
 * after a page is dropped counts nothing).
 */
export const unreadSince = (total: number, atLeave: number): number => Math.max(0, total - atLeave);

/** The pill's words: the label, then how many messages wait below (past 99 it stops counting). The arrow is an icon beside them. */
export const pillText = (label: string, unread: number): string =>
  `${label}${unread > 0 ? `  ${unread > 99 ? "99+" : unread}` : ""}`;

const nothing = (): void => undefined;

/**
 * Glides to the live end: one viewport of eased scroll steps, one per frame over `ms`, then the
 * jump itself, which lands exactly however far away the end was. 0 ms is the jump alone.
 * Returns a canceller.
 */
export function glideToTail(handle: VirtualFeedHandle, ms: number): () => void {
  if (ms <= 0) {
    handle.jumpToTail();
    return nothing;
  }
  const start = performance.now();
  let moved = 0;
  let cancel = nothing;
  const step = (): void => {
    const t = (performance.now() - start) / ms;
    if (t >= 1) {
      handle.jumpToTail();
      return;
    }
    const share = curve("in-out", t);
    handle.scrollBy(share - moved, "viewport");
    moved = share;
    cancel = onFrame(step);
  };
  cancel = onFrame(step);
  return () => cancel();
}
