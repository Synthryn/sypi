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

/**
 * A rule's colour. On cells the hairline is mixed for the page and cannot be seen on a dialog's
 * floating ground, where the dialog's own frame colour draws it.
 */
export const RULE_ON_FLOATING = "cell:border-input";
