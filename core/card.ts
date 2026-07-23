/**
 * jardopi-core/card — the shared bordered-card surface every tool result
 * renders through: collapsed header + footer, full payload behind ctrl+o.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { clampLines } from "./width.ts";

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

export const EXPAND_HINT = "ctrl+o for full output";

// `frameCard` moved to the primitives tier (`tui/card.ts`); re-exported so
// existing core/card.ts importers keep resolving.
export { frameCard } from "./tui/card.ts";

/** Wrap a width→lines builder in a width-clamped, cached component. */
export function linesComponent(build: (width: number) => string[]): Component {
  let cache: { width: number; lines: string[] } | undefined;
  return {
    render(width: number): string[] {
      if (cache === undefined || cache.width !== width) {
        cache = { width, lines: clampLines(build(width), width) };
      }
      return cache.lines;
    },
    invalidate(): void {
      cache = undefined;
    },
  };
}
