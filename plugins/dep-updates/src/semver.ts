import type { Jump } from "./config.ts";

const VERSION = /^[v=\s]*(\d+)(?:\.(\d+))?(?:\.(\d+))?/u;

function numbers(version: string): [number, number, number] | undefined {
  const found = VERSION.exec(version);
  return found ? [Number(found[1]), Number(found[2] ?? 0), Number(found[3] ?? 0)] : undefined;
}

/**
 * How big the step from `current` to `target` is, or "" when it is no step forward or either is not a
 * version (a git ref, a path, `*`). Only the first three numbers count (4-part Python versions and
 * Go pseudo-versions compare on those); a change after them reads as a patch.
 */
export function jumpOf(current: string, target: string): Jump | "" {
  const from = numbers(current);
  const to = numbers(target);
  if (!from || !to) return "";
  for (const [at, jump] of [
    [0, "major"],
    [1, "minor"],
    [2, "patch"],
  ] as const) {
    const a = from[at] ?? 0;
    const b = to[at] ?? 0;
    if (b > a) return jump;
    if (b < a) return "";
  }
  return current.replace(/^[v=\s]+/u, "") === target.replace(/^[v=\s]+/u, "") ? "" : "patch";
}

export const RANK: Readonly<Record<Jump, number>> = { patch: 0, minor: 1, major: 2 };
