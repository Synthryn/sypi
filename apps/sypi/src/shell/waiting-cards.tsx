import { useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { regionRef } from "../features/tour/regions.ts";
import { Slot } from "../slots/slot.tsx";
import { createStore } from "../state/create-store.ts";
import { useEnvironment } from "../theme/context.tsx";
import { useStore } from "../state/store.ts";
import { CardRows } from "../ui/card-rows.ts";
import { sharedRows, TOUCH_EXTRA_ROWS, useMetrics } from "../ui/metrics.ts";
import { freeRows } from "./main-area.ts";
import { cardClass, openedCardRows } from "./shell-classes.ts";

/** Rows the waiting cards take now; a draft typed under them gets what is left. */
export const waitingCardRows = createStore(0);

/** The question and the approval above the message box: they keep their height, the rest yields. */
export function WaitingCards(): ReactElement {
  const { ask, layout } = useEnvironment().config;
  const window = useRenderContext().viewport.rows;
  const bottom = useStore(freeRows, (row) => row ?? window);
  const [asking, setAsking] = useState(false);
  const [approving, setApproving] = useState(false);
  const { touch } = useMetrics();
  // Tall controls beside a card leave it less than the window's height says.
  const free = Math.min(window, bottom) - (touch ? TOUCH_EXTRA_ROWS : 0);
  const rows = asking && approving ? sharedRows(free) : free;
  return (
    <CardRows.Provider value={rows}>
      <div
        className="flex flex-col min-h-0 shrink"
        onLayoutChange={(event) => waitingCardRows.set(event.contentRect.height)}
      >
        <div
          className={cardClass(ask.minRows, ask.maxRows, rows)}
          onLayoutChange={(event) => setAsking(event.rect.height > 0)}
        >
          <Slot id="ask" />
        </div>
        <div
          ref={regionRef("approvals")}
          // The card holds itself to its setting until it is opened.
          className={cardClass(layout.dockMinRows, openedCardRows(rows, layout.dockMaxRows), rows)}
          onLayoutChange={(event) => setApproving(event.rect.height > 0)}
        >
          <Slot id="approval" />
        </div>
      </div>
    </CardRows.Provider>
  );
}
