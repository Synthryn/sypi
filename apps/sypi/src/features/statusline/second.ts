import { useTicker } from "../ticker.ts";
import type { StatuslineConfig } from "../../config/domains/statusline.ts";

/** Redraws the caller every second while the bar lists a clock that shows seconds; otherwise nothing ticks. */
export function useSecondTick(sc: StatuslineConfig): void {
  const lists = [sc.left, sc.center, sc.right, sc.narrowLeft, sc.narrowCenter, sc.narrowRight];
  useTicker(sc.clockSeconds && lists.some((ids) => ids.includes("clock")), 1000);
}
