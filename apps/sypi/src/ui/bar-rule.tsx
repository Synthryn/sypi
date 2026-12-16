import type { ReactElement } from "react";
import { useGraphicsProven } from "../shell/graphics.tsx";
import { useCellCorners } from "./rounded.tsx";

/**
 * The hair rule under a top bar. A graphics terminal draws it as a pixel line inside the bar's last
 * row, so the bar keeps its rows; cells would spend a whole row on it, so they go without (like the
 * status line) and strict ASCII keeps the bordered row. Until a probe reply proves pixels the engine
 * may still paint cells, where the overlay would be a whole row over the bar's text: keep the border. `frame` goes on the bar, `rule` is its last child.
 */
export function useBarRule(): { readonly frame: string; readonly rule: ReactElement | null } {
  const proven = useGraphicsProven();
  const cells = useCellCorners();
  if (proven) {
    return {
      frame: "relative",
      rule: <div aria-hidden="true" className="absolute inset-x-0 bottom-0 border-b border-hair" />,
    };
  }
  return { frame: cells ? "" : "border-b border-hair", rule: null };
}
