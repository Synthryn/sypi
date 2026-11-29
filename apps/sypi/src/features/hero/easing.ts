import type { Easing } from "../../config/domains/hero.ts";

/** The eased share (0-1) of a move that is `t` (0-1) of the way through. */
export function ease(kind: Easing, t: number): number {
  const x = Math.min(1, Math.max(0, t));
  if (kind === "ease-in") return x * x * x;
  if (kind === "ease-out") return 1 - (1 - x) ** 3;
  if (kind === "ease-in-out") return x < 0.5 ? 4 * x * x * x : 1 - (-2 * x + 2) ** 3 / 2;
  return x;
}
