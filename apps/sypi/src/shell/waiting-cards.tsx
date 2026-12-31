import { useEffect, useState, type ReactElement } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { regionRef } from "../features/tour/regions.ts";
import { Slot, useSlotEmpty } from "../slots/slot.tsx";
import { useEnvironment } from "../theme/context.tsx";
import { useStore } from "../state/store.ts";
import { CardRows, waitingCardRows } from "../ui/card-rows.ts";
import { sharedRows, TOUCH_EXTRA_ROWS, useMetrics } from "../ui/metrics.ts";
import { freeRows } from "./main-area.ts";
import { cardClass, openedCardRows } from "./shell-classes.ts";

/** Rows the message box leaves to the cards once it has stepped aside for a question. */
const BOX_ROWS = 5;

/** The question and the approval above the message box: they keep their height, the rest yields. */
export function WaitingCards(): ReactElement {
  const { ask, layout } = useEnvironment().config;
  const window = useRenderContext().viewport.rows;
  const bottom = useStore(freeRows, (row) => row ?? window);
  const [asking, setAsking] = useState(false);
  const [approving, setApproving] = useState(false);
  // A shell without this place has no card to give rows to.
  useEffect(() => () => waitingCardRows.set(0), []);
  const { touch } = useMetrics();
  const boxRows = useSlotEmpty("composer") ? BOX_ROWS : 0;
  // Tall controls beside a card leave it less than the window's height says.
  const free = Math.min(window, bottom) + boxRows - (touch ? TOUCH_EXTRA_ROWS : 0);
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
