/**
 * jardopi-core/card — the shared bordered-card surface (the T-330 UI kit).
 *
 * One omp-style rounded card, promoted from the identical copies that lived in
 * jardopi-tools, jardopi-mysql, jardopi-atlassian, and jardopi-slop. Every tool
 * result renders through the same frame:
 *
 *     ╭─ <glyph> <tool> <op>  <mark> <target> → <summary> ──╮
 *     │ <body line — collapsed: error detail only>          │
 *     ╰─ ctrl+o for full output ────────────────────────────╯
 *
 * The collapsed card is header + footer only (plus a failure's first error
 * line); the full payload sits behind ctrl+o (`EXPAND_HINT`). `linesComponent`
 * wraps a width→lines builder in the standard width-clamped, cached component
 * every card renderer mounts.
 */
import type { ThemeColor } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { clampLines } from "./width.ts";

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

/** Standard footer hint shown while collapsed with more payload behind ctrl+o. */
export const EXPAND_HINT = "ctrl+o for full output";

// `frameCard` moved to the primitives tier (`tui/card.ts`) under T-336; this
// re-export keeps the existing card consumers (ask, mysql, …) importing from
// core/card.ts unchanged. Migrating them to `card()` is T-340's job.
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
