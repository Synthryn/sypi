import { contrast, ensureContrast, readableOn } from "../../../theme/color.ts";
import type { Palette } from "../../../../../../packages/plugin-sdk/src/draw/hex.ts";

/** Least contrast of text on its background and of a line on the theme (WCAG: normal text, graphics). */
export const TEXT_CONTRAST = 4.5;
export const LINE_CONTRAST = 3;

/**
 * The theme's colours moved just far enough that text (`ink`) reads at {@link TEXT_CONTRAST} on the
 * canvas and both fills, and lines (`subtle`, `accent`, `border`) at {@link LINE_CONTRAST} on the
 * canvas and the surface. A theme that already passes is returned unchanged.
 */
export function tamePalette(palette: Palette): Palette {
  const fills = [palette.canvas, palette.surface, palette.raised];
  const grounds = [palette.canvas, palette.surface];
  return {
    ...palette,
    ink: ensureContrast(palette.ink, fills, TEXT_CONTRAST),
    subtle: ensureContrast(palette.subtle, grounds, LINE_CONTRAST),
    accent: ensureContrast(palette.accent, grounds, LINE_CONTRAST),
    border: ensureContrast(palette.border, grounds, LINE_CONTRAST),
  };
}

const STYLE_LINE = /^([^\S\r\n]*(?:classDef\s+\S+|style\s+\S+|linkStyle\s+\S+))([^\n\r]*)$/gmu;
const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/iu;
const full = (hex: string): string =>
  hex.length === 4 ? `#${hex.slice(1).replaceAll(/./gu, "$&$&")}` : hex.toLowerCase();

/**
 * The author's own `style`, `classDef` and `linkStyle` colours in a Mermaid source, kept where they
 * read: text is moved to {@link TEXT_CONTRAST} on its fill (or added when a fill has none), and a
 * stroke to {@link LINE_CONTRAST} on the canvas. Only hex colours are known; others are left.
 * shortcut: lines are checked, not the unstyled defaults inside the renderer, which `tamePalette` covers.
 */
export function tameMermaidStyles(source: string, palette: Palette): string {
  return source.replace(STYLE_LINE, (_line, head: string, body: string) => {
    const props = body
      .trim()
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p !== "")
      .map((p) => {
        const at = p.indexOf(":");
        return at < 0
          ? ([p, ""] as const)
          : ([p.slice(0, at).trim(), p.slice(at + 1).trim()] as const);
      });
    const value = (name: string): string | undefined => props.find(([k]) => k === name)?.[1];
    const fillRaw = value("fill");
    const fill = fillRaw !== undefined && HEX.test(fillRaw) ? full(fillRaw) : undefined;
    const set = (name: string, to: string): void => {
      const at = props.findIndex(([k]) => k === name);
      if (at < 0) props.push([name, to]);
      else props[at] = [name, to];
    };
    if (fill !== undefined) {
      const text = value("color");
      const own = text !== undefined && HEX.test(text) ? full(text) : undefined;
      if (own !== undefined) set("color", ensureContrast(own, [fill], TEXT_CONTRAST));
      else if (text === undefined)
        set("color", ensureContrast(readableOn(fill, "#ffffff", "#000000"), [fill], TEXT_CONTRAST));
    }
    for (const name of ["stroke", "line"] as const) {
      const stroke = value(name);
      if (
        stroke !== undefined &&
        HEX.test(stroke) &&
        contrast(full(stroke), palette.canvas) < LINE_CONTRAST
      )
        set(name, ensureContrast(full(stroke), [palette.canvas], LINE_CONTRAST));
    }
    return props.length === 0
      ? head
      : `${head} ${props.map(([k, v]) => (v === "" ? k : `${k}:${v}`)).join(",")}`;
  });
}
