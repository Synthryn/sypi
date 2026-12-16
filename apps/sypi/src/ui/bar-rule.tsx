import type { ReactElement } from "react";
import { useGraphics } from "../shell/graphics.tsx";
import { useCellCorners } from "./rounded.tsx";

/**
 * The hair rule under a top bar. A graphics terminal draws it as a pixel line inside the bar's last
 * row, so the bar keeps its rows; cells would spend a whole row on it, so they go without (like the
 * status line) and strict ASCII keeps the bordered row. `frame` goes on the bar, `rule` is its last child.
 */
export function useBarRule(): { readonly frame: string; readonly rule: ReactElement | null } {
  const graphics = useGraphics();
  const cells = useCellCorners();
  if (graphics) {
    return {
      frame: "relative",
      rule: (
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 border-b border-hair"
        />
      ),
    };
  }
  return { frame: cells ? "" : "border-b border-hair", rule: null };
}
