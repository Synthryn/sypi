import type { DirectHandle } from "@synthryn/sytui";

interface Span {
  readonly row: number;
  readonly height: number;
}

/**
 * The scroll offset that brings `target` into `frame`; undefined when all of it is in view already.
 * One taller than the frame shows its start, and stays where it is while it fills the frame: its two
 * ends never fit together, so following each in turn would scroll for ever.
 */
export function revealOffset(frame: Span, target: Span, offset: number): number | undefined {
  const above = frame.row - target.row;
  const below = target.row + target.height - (frame.row + frame.height);
  if (above >= 0 && below >= 0) return undefined;
  if (above > 0 || (below > 0 && target.height > frame.height)) return Math.max(0, offset - above);
  if (below > 0) return offset + below;
  return undefined;
}

/** Scrolls `box` by as many rows as `target` lies outside it; nothing when it is already in view. */
export function revealIn(box: DirectHandle | null, target: DirectHandle): void {
  const frame = box?.getRect();
  const row = target.getRect();
  const at = box?.getScroll();
  if (box === null || !frame || !row || !at) return;
  const to = revealOffset(frame, row, at.offset.row);
  if (to !== undefined) box.scrollTo(to, { smooth: false });
}
