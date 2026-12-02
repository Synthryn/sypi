import { createContext } from "react";
import type { DirectHandle } from "sytui";

/** Gives a page's key field the focus back, so keys keep working after a click on a button. */
export const Refocus = createContext<() => void>(() => undefined);

/** Scrolls a scrolling page so a button that just took the focus (Tab) is on screen. */
export const Reveal = createContext<(target: DirectHandle) => void>(() => undefined);

/** What a page's text field does on Escape: close the page. A field outside a page has none. */
export const Leave = createContext<(() => void) | undefined>(undefined);
