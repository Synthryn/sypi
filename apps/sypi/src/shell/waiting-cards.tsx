import type { ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { regionRef } from "../features/tour/regions.ts";
import { Slot } from "../slots/slot.tsx";
import { createStore } from "../state/create-store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { cardClass, openedCardRows } from "./shell-classes.ts";

/** Rows the waiting cards take now; a draft typed under them gets what is left. */
export const waitingCardRows = createStore(0);

/** The question and the approval above the message box: they keep their height, the rest yields. */
export function WaitingCards(): ReactElement {
  const { ask, layout } = useEnvironment().config;
  const { rows } = useRenderContext().viewport;
  return (
    <div
      className="flex flex-col shrink-0"
      onLayoutChange={(event) => waitingCardRows.set(event.contentRect.height)}
    >
      <div className={cardClass(ask.minRows, ask.maxRows, rows)}>
        <Slot id="ask" />
      </div>
      <div
        ref={regionRef("approvals")}
        // The card holds itself to its setting until it is opened.
        className={cardClass(layout.dockMinRows, openedCardRows(rows, layout.dockMaxRows), rows)}
      >
        <Slot id="approval" />
      </div>
    </div>
  );
}
