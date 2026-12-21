import type { ReactElement } from "react";
import { useGraphics, useGraphicsProven } from "../shell/graphics.tsx";

/**
 * The hair rule under a top bar. A graphics terminal draws it as a pixel line inside the bar's last
 * row, so the bar keeps its rows; cells (ASCII too, where the row would read as a dashed line) would
 * spend a whole row on it, so they go without, like the status line: the bar's fill separates it. Until a probe reply proves pixels the engine
 * may still paint cells, where the overlay would be a whole row over the bar's text: keep the border. `frame` goes on the bar, `rule` is its last child.
 */
export function useBarRule(
  edge: "top" | "bottom" | "right" = "bottom",
  /** False for a bar that never gives its rule a row of its own: until pixels are proven, the fill alone separates it. */
  spendRow = true,
): {
  readonly frame: string;
  readonly rule: ReactElement | null;
} {
  const place = {
    top: "inset-x-0 top-0 border-t",
    bottom: "inset-x-0 bottom-0 border-b",
    right: "inset-y-0 right-0 border-r",
  }[edge];
  const proven = useGraphicsProven();
  const cells = !useGraphics();
  if (proven) {
    return {
      frame: "relative",
      rule: <div aria-hidden="true" className={`absolute ${place} border-hair`} />,
    };
  }
  return {
    frame:
      (cells || !spendRow) && edge === "bottom" ? "" : `${place.split(" ").at(-1)} border-hair`,
    rule: null,
  };
}
