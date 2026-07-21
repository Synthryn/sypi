/**
 * jardopi-core/tui/frame — frame glyphs, the horizontal rule, and an untitled
 * frame (primitives tier, T-345).
 *
 * The box-drawing chrome every bordered surface shares, owned in one place so an
 * extension never embeds a raw box-drawing glyph (the check-boundaries UI rule).
 * `FRAME_GLYPHS` carries the rounded and square corner/edge sets — `card` and the
 * editor/ask boxes draw from them; `rule` is the one-line horizontal separator
 * (every board/settings divider); `plainFrame` wraps body lines in an untitled
 * square-or-rounded border (the *titled* variant is `card`, which shares these
 * glyphs).
 */
import type { Fg } from "../card.ts";
import { truncateToWidth, visibleWidth } from "../width.ts";
import type { LineBuilder } from "./layout.ts";
import { padTo } from "./layout.ts";

/** One frame's corner + edge glyphs. */
export interface FrameGlyphSet {
  readonly tl: string;
  readonly tr: string;
  readonly bl: string;
  readonly br: string;
  readonly h: string;
  readonly v: string;
}

/** Rounded (omp-style) and square frame glyph sets — the one home for the glyphs. */
export const FRAME_GLYPHS: { readonly rounded: FrameGlyphSet; readonly square: FrameGlyphSet } = {
  rounded: { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" },
  square: { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "─", v: "│" },
} as const;

/** Which glyph set a frame draws with. */
export type FrameVariant = "rounded" | "square";

/**
 * A horizontal rule as a `LineBuilder`: one line of `char` repeated to the render
 * width. `char` defaults to the frame horizontal glyph; an empty `char` falls
 * back to it. Paint the single line through a theme role at the call site.
 */
export function rule(char: string = FRAME_GLYPHS.rounded.h): LineBuilder {
  const c = char.length > 0 ? char : FRAME_GLYPHS.rounded.h;
  return (width) => [c.repeat(Math.max(0, Math.floor(width)))];
}

/** An untitled bordered frame around pre-coloured body lines. */
export interface PlainFrameSpec {
  /** Body lines between the borders (each truncates to the inner width). */
  readonly body: readonly string[];
  /** Rounded (default) or square glyphs. */
  readonly variant?: FrameVariant;
  /** Theme colouring function (`theme.fg`, or a test double) — borders render dim. */
  readonly fg: Fg;
}

/**
 * An untitled square-or-rounded frame — `card` without the title/status/hint
 * chrome. Every line is built to exactly the render width (an over-wide body line
 * truncates) so a border can never wrap. Titled surfaces use `card`, which shares
 * `FRAME_GLYPHS`.
 */
export function plainFrame(spec: PlainFrameSpec): LineBuilder {
  const g = FRAME_GLYPHS[spec.variant ?? "rounded"];
  const { fg } = spec;
  return (width) => {
    const w = Math.max(2, width);
    const inner = Math.max(1, w - 4);
    const lines = [fg("dim", g.tl + g.h.repeat(w - 2) + g.tr)];
    for (const raw of spec.body) {
      const shown = visibleWidth(raw) <= inner ? raw : truncateToWidth(raw, inner, "…");
      lines.push(`${fg("dim", g.v + " ")}${padTo(shown, inner)}${fg("dim", " " + g.v)}`);
    }
    lines.push(fg("dim", g.bl + g.h.repeat(w - 2) + g.br));
    return lines;
  };
}
