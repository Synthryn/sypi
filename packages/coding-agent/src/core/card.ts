/**
 * Package-owned bordered-card adapter for shared tool-result surfaces.
 * renders through: collapsed header + footer, full payload behind ctrl+o.
 */
import { clampLines, type Component } from "@synthryn/sypi-tui";
import type { ThemeColor } from "../modes/interactive/theme/theme.ts";

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

export const EXPAND_HINT = "ctrl+o for full output";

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
