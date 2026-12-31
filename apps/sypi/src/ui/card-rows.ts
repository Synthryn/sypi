import { createContext, useContext } from "react";
import { useRenderContext } from "@synthryn/sytui";
import { createStore } from "../state/create-store.ts";

/** Rows the waiting cards take now; a draft typed under them gets what is left. */
export const waitingCardRows = createStore(0);

/** Below this height the tall controls of a touch window would leave a waiting card no rows for its request and answers. */
export const CARD_AND_TALL_ROWS = 27;

/** Set for the header, the message box, the status bar and the waiting cards while the last need the rows of tall controls. */
export const LowControls = createContext(false);

/** Window rows a waiting card may count on, where a pane or another card takes some of them. */
export const CardRows = createContext<number | undefined>(undefined);

/** The rows a docked card sizes itself by: the window's, or what its place in the shell leaves of them. */
export function useCardRows(): number {
  const { rows } = useRenderContext().viewport;
  return useContext(CardRows) ?? rows;
}
