import type { ReactElement } from "react";
import { useGraphics } from "../shell/graphics.tsx";

/**
 * The hair rule under a top bar. A graphics terminal draws it as a pixel line inside the bar's last
 * row, so the bar keeps its rows; cells (ASCII too, where the row would read as a dashed line) would
 * spend a whole row on it, so they go without, like the status line: the bar's fill separates it. `frame` goes on the bar, `rule` is its last child.
 */
export function useBarRule(edge: "top" | "bottom" | "right" = "bottom"): {
  readonly frame: string;
  readonly rule: ReactElement | null;
} {
  const place = {
    top: "inset-x-0 top-0 border-t",
    bottom: "inset-x-0 bottom-0 border-b",
    right: "inset-y-0 right-0 border-r",
  }[edge];
  if (useGraphics()) {
    return {
      frame: "relative",
      rule: (
        <div aria-hidden="true" className={`absolute ${place} border-hair pointer-events-none`} />
      ),
    };
  }
  return { frame: edge === "bottom" ? "" : `${place.split(" ").at(-1)} border-hair`, rule: null };
}
