import { createContext, useContext } from "react";

/** True inside a `Card`: its raised fill is the same as a secondary control's, so those sink to the canvas fill. */
const OnCard = createContext(false);
export const OnCardProvider = OnCard.Provider;
export const useOnCard = (): boolean => useContext(OnCard);
