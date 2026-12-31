import { useRenderContext } from "@synthryn/sytui";
import type { SypiConfig } from "../../config/schema.ts";
import { CHROME_ROWS } from "../../shell/shell-classes.ts";
import { freeRows } from "../../shell/main-area.ts";
import { useStore } from "../../state/store.ts";
import { waitingCardRows } from "../../ui/card-rows.ts";
import { TOUCH_EXTRA_ROWS, useMetrics } from "../../ui/metrics.ts";
import { visualRows } from "./model.ts";

/** Rows of the message box for a draft at a width: it grows with the draft to its setting or what a short window and a waiting card leave, then scrolls. */
export function useDraftRows(
  config: SypiConfig["composer"],
): (draft: string, width: number) => number {
  const cards = useStore(waitingCardRows, (taken) => taken);
  const { rows } = useRenderContext().viewport;
  const free = useStore(freeRows, (row) => Math.min(rows, row ?? rows));
  const { touch } = useMetrics();
  const room = Math.max(1, free - CHROME_ROWS - (touch ? TOUCH_EXTRA_ROWS : 0) - cards);
  return (draft, width) =>
    Math.min(
      room,
      Math.max(config.minRows, config.maxRows),
      Math.max(config.minRows, visualRows(draft, width)),
    );
}
