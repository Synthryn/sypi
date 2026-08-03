import { truncateToWidth, visibleWidth } from "@synthryn/sypi-tui";
import type { LineBuilder } from "./component.ts";
import { padTo } from "./layout.ts";
import type { Foreground } from "./span.ts";

export interface FrameGlyphSet {
  readonly tl: string;
  readonly tr: string;
  readonly bl: string;
  readonly br: string;
  readonly h: string;
  readonly v: string;
}

export const FRAME_GLYPHS: {
  readonly rounded: FrameGlyphSet;
  readonly square: FrameGlyphSet;
} = {
  rounded: { tl: "╭", tr: "╮", bl: "╰", br: "╯", h: "─", v: "│" },
  square: { tl: "┌", tr: "┐", bl: "└", br: "┘", h: "─", v: "│" },
};

export const FRAME_HORIZONTAL = FRAME_GLYPHS.rounded.h;

export type FrameVariant = keyof typeof FRAME_GLYPHS;

/** Build one horizontal frame rule at live terminal width. */
export function rule(character: string = FRAME_HORIZONTAL): LineBuilder {
  const selected = character === "" ? FRAME_HORIZONTAL : character;
  return (width) => [selected.repeat(Math.max(0, Math.floor(width)))];
}

export interface PlainFrameSpec {
  readonly body: readonly string[];
  readonly variant?: FrameVariant;
  readonly fg: Foreground;
}

/** Build an untitled frame whose body and borders fit the live terminal width. */
export function plainFrame(spec: PlainFrameSpec): LineBuilder {
  const glyphs = FRAME_GLYPHS[spec.variant ?? "rounded"];
  return (width) => {
    const frameWidth = Math.max(2, width);
    const innerWidth = Math.max(1, frameWidth - 4);
    const lines = [spec.fg("dim", glyphs.tl + glyphs.h.repeat(frameWidth - 2) + glyphs.tr)];
    for (const raw of spec.body) {
      const shown = visibleWidth(raw) <= innerWidth ? raw : truncateToWidth(raw, innerWidth, "…");
      lines.push(
        `${spec.fg("dim", `${glyphs.v} `)}${padTo(shown, innerWidth)}${spec.fg("dim", ` ${glyphs.v}`)}`,
      );
    }
    lines.push(spec.fg("dim", glyphs.bl + glyphs.h.repeat(frameWidth - 2) + glyphs.br));
    return lines;
  };
}
