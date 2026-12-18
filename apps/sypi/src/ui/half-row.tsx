import { useGraphics } from "../shell/graphics.tsx";

/**
 * A highlight two rows tall behind one line of text: the text sits on its top row, and where the
 * engine draws pixels the highlight's box moves half a row up, so the text is in the middle of it
 * (text is drawn in whole cells; only the box moves). On cells the highlight stays where it is.
 */
export function useHighlightLift(): string {
  return useGraphics() ? "-translate-y-[0.5rem]" : "";
}
