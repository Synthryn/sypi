import { createContext, useContext } from "react";

/**
 * What the content stands on. True inside a `Card`: its raised fill is the same as a secondary
 * control's, so those sink to the canvas fill. "sheet" is a modal's own content column, where a
 * list row's fill stands `SHEET_BLEED` out of the column so its words stay on it.
 */
const OnCard = createContext<boolean | "sheet">(false);
export const OnCardProvider = OnCard.Provider;
export const useOnCard = (): boolean => useContext(OnCard) !== false;
export const useInSheet = (): boolean => useContext(OnCard) === "sheet";
