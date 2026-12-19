import { useGraphics } from "../shell/graphics.tsx";
import { useEnvironment } from "../theme/context.tsx";

/**
 * Whether boxes are drawn on cells (Rex, tmux, a terminal without Kitty graphics) with unicode glyphs.
 * ASCII mode has no corner glyph: its boxes stay square.
 */
export function useCellCorners(): boolean {
  const { config } = useEnvironment();
  return !useGraphics() && !config.appearance.ascii;
}
