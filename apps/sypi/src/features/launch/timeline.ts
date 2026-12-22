import { curve, lerpCells } from "../../ui/motion.ts";

const SCRIM = 0.92;

export interface Look {
  /** Opacity of the veil over the app, 0-1. */
  readonly scrim: number;
  /** Height of the mark in rows; 0 while it is not drawn. */
  readonly markRows: number;
  /** How far the title is from its place, in rows, and how much of its colour shows, 0-1. */
  readonly titleRise: number;
  readonly titleOpacity: number;
}

/** How far `p` is through `from`..`to`, 0-1. */
export const span = (p: number, from: number, to: number): number =>
  Math.min(1, Math.max(0, (p - from) / (to - from)));

/**
 * The intro at progress `p` (0-1): the app dims, the mark springs in to `target` rows, the title
 * rises into place, they hold, and everything leaves together over the last quarter.
 */
export function look(p: number, target: number): Look {
  const leaving = curve("in-out", span(p, 0.75, 1));
  const arrived = curve("out", span(p, 0.22, 0.55));
  return {
    scrim: SCRIM * curve("out", span(p, 0, 0.15)) * (1 - leaving),
    markRows:
      p >= 1
        ? 0
        : Math.round(
            lerpCells(2, target, curve("spring", span(p, 0.08, 0.45))) *
              (p < 0.08 ? 0 : 1 - curve("in", span(p, 0.75, 1))),
          ),
    titleRise: lerpCells(3, 0, arrived),
    titleOpacity: arrived * (1 - leaving),
  };
}
