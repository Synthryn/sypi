import { flatten } from "../../../theme/color.ts";
import type { ColorRole, Theme } from "../../../theme/tokens.ts";
import { tamePalette } from "./contrast.ts";
import type { Palette } from "../../../../../../packages/plugin-sdk/src/draw/hex.ts";

/** The colours a diagram is drawn with: the active theme's roles, translucent ones flattened over the canvas, then moved to readable contrast. */
export function palette(theme: Theme): Palette {
  return tamePalette(themed(theme));
}

function themed(theme: Theme): Palette {
  const { colors } = theme;
  const flat = (role: ColorRole): string => flatten(colors[role], colors.canvas);
  return {
    scheme: theme.scheme,
    canvas: flat("canvas"),
    surface: flat("surface"),
    raised: flat("raised"),
    ink: flat("ink"),
    subtle: flat("subtle"),
    border: flat("border"),
    accent: flat("accent"),
  };
}
