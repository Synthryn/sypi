import { createRequire } from "node:module";
import { createStore } from "../state/create-store.ts";

/**
 * Whether icon-only buttons wear their tooltip. The tooltip machinery (react-stately) costs tens of
 * milliseconds to load, so the client holds it back until the first screen is drawn and the late
 * features are in; every other mount (tests, overlays opened later) has it from the start.
 */
export const tooltipsReady = createStore(true);

/**
 * Load react-stately now. Requiring it from SyTUI's location fills the same module cache entry
 * SyTUI's own lazy load reads; where it is not resolvable from here, SyTUI loads it on the first
 * tooltip, as before.
 */
export function preloadTooltips(): void {
  try {
    createRequire(import.meta.resolve("sytui"))("react-stately");
  } catch {
    // SyTUI loads it itself
  }
}

/**
 * Turn the tooltips on, loading react-stately first in a task of its own, so the stall lands while
 * the screen is idle instead of inside the first hover or keystroke that renders a tooltip.
 */
export function enableTooltips(): void {
  setImmediate(() => {
    preloadTooltips();
    tooltipsReady.set(true);
  });
}
