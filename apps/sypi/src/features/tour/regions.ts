import type { DirectHandle } from "sytui";

/** A rectangle in terminal cells. */
export interface RegionRect {
  readonly column: number;
  readonly row: number;
  readonly width: number;
  readonly height: number;
}

/** The parts of the screen a callout can outline. */
export type TourRegion =
  | "header"
  | "transcript"
  | "composer"
  | "approvals"
  | "statusline"
  | "sidebarLeft"
  | "sidebarRight";

type RegionRef = { current: DirectHandle | null };

const refs = new Map<TourRegion, RegionRef>();

/**
 * The `ref` the shell puts on the element of a region, so the tour can ask where that element is
 * drawn right now. One ref per region for the process, like the other client-wide registries.
 */
export function regionRef(id: TourRegion): RegionRef {
  const held = refs.get(id) ?? { current: null };
  refs.set(id, held);
  return held;
}

/** Where the region is on screen after the last frame; `null` when it is not drawn or takes no cell. */
export function regionRect(id: TourRegion): RegionRect | null {
  const rect = refs.get(id)?.current?.getRect() ?? null;
  return rect !== null && rect.width > 0 && rect.height > 0 ? rect : null;
}
