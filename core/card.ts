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
import { clampLines, truncateToWidth, visibleWidth } from "./width.ts";

/** A theme colouring function — `theme.fg`, or a test double. */
export type Fg = (color: ThemeColor, text: string) => string;

/** Standard footer hint shown while collapsed with more payload behind ctrl+o. */
export const EXPAND_HINT = "ctrl+o for full output";

/**
 * omp-style rounded card. `header` and `body` arrive pre-coloured; borders and
 * the optional footer `hint` render dim. Every line is built to exactly
 * `width` columns — the hint drops and the header truncates when width runs
 * out — so a border can never wrap.
 */
export function frameCard(
  header: string,
  body: readonly string[],
  hint: string | undefined,
  width: number,
  fg: Fg,
): string[] {
  const shownHeader = truncateToWidth(header, Math.max(1, width - 6), "…");
  const topFill = Math.max(0, width - 5 - visibleWidth(shownHeader));
  const lines = [`${fg("dim", "╭─ ")}${shownHeader} ${fg("dim", `${"─".repeat(topFill)}╮`)}`];
  const inner = Math.max(1, width - 4);
  for (const raw of body) {
    const shown = visibleWidth(raw) <= inner ? raw : truncateToWidth(raw, inner, "…");
    const pad = " ".repeat(Math.max(0, inner - visibleWidth(shown)));
    lines.push(`${fg("dim", "│ ")}${shown}${pad}${fg("dim", " │")}`);
  }
  if (hint !== undefined && visibleWidth(hint) <= width - 6) {
    lines.push(fg("dim", `╰─ ${hint} ${"─".repeat(width - 5 - visibleWidth(hint))}╯`));
  } else {
    lines.push(fg("dim", `╰${"─".repeat(Math.max(0, width - 2))}╯`));
  }
  return lines;
}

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
