import { useRenderContext } from "@synthryn/sytui";
import type { SypiConfig } from "../../config/schema.ts";
import { CHROME_ROWS } from "../../shell/shell-classes.ts";
import { mainBottom } from "../../shell/main-area.ts";
import { waitingCardRows } from "../../shell/waiting-cards.tsx";
import { useStore } from "../../state/store.ts";
import { visualRows } from "./model.ts";

/** Rows of the message box: it grows with the draft to its setting or what a short window and a waiting card leave, then scrolls. */
export function useDraftRows(draft: string, width: number, config: SypiConfig["composer"]): number {
  const cards = useStore(waitingCardRows, (taken) => taken);
  const { rows } = useRenderContext().viewport;
  const free = useStore(mainBottom, (row) => Math.min(rows, row ?? rows));
  const room = Math.max(1, free - CHROME_ROWS - cards);
  return Math.min(
    room,
    Math.max(config.minRows, config.maxRows),
    Math.max(config.minRows, visualRows(draft, width)),
  );
}
