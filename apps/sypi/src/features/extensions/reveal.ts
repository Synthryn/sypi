import type { DirectHandle } from "sytui";

/** Scrolls `box` by as many rows as `target` lies outside it; nothing when it is already in view. */
export function revealIn(box: DirectHandle | null, target: DirectHandle): void {
  const frame = box?.getRect();
  const row = target.getRect();
  const at = box?.getScroll();
  if (box === null || !frame || !row || !at) return;
  const above = frame.row - row.row;
  const below = row.row + row.height - (frame.row + frame.height);
  if (above > 0) box.scrollTo(Math.max(0, at.offset.row - above), { smooth: false });
  else if (below > 0) box.scrollTo(at.offset.row + below, { smooth: false });
}
