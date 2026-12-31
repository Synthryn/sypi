import { createContext, useContext } from "react";
import { useRenderContext } from "@synthryn/sytui";

/** Window rows a waiting card may count on, where a pane or another card takes some of them. */
export const CardRows = createContext<number | undefined>(undefined);

/** The rows a docked card sizes itself by: the window's, or what its place in the shell leaves of them. */
export function useCardRows(): number {
  const { rows } = useRenderContext().viewport;
  return useContext(CardRows) ?? rows;
}
