import type { SeparatorStyle } from "../../config/domains/statusline-style.ts";

/** Where the bar sits. A side column needs room: on a terminal narrower than `narrowBelow` it goes to the bottom. */
export function placement(
  sc: { readonly position: "top" | "bottom" | "side"; readonly narrowBelow: number },
  columns: number,
): "top" | "bottom" | "side" {
  return sc.position === "side" && columns < sc.narrowBelow ? "bottom" : sc.position;
}

/** Each style as drawn between segments, and its stand-in when the terminal draws ASCII only. */
const STYLES: Readonly<Record<Exclude<SeparatorStyle, "custom">, readonly [string, string]>> = {
  pipe: [" \u2502 ", " | "],
  slash: [" / ", " / "],
  powerline: [" \ue0b0 ", " >> "],
  "powerline-thin": [" \ue0b1 ", " > "],
  block: [" \u2588 ", " # "],
  ascii: [" > ", " > "],
  none: [" ", " "],
};

/** The text between two segments: the style's, or `custom` for the Separator setting. */
export function separatorOf(style: SeparatorStyle, custom: string, ascii: boolean): string {
  // The mockup draws the text between single spaces, however the setting pads it.
  if (style === "custom") return custom.trim() === "" ? custom : ` ${custom.trim()} `;
  const [glyph, plain] = STYLES[style];
  return ascii ? plain : glyph;
}
