import { createStore } from "../state/create-store.ts";

/**
 * Whether icon-only buttons wear their tooltip. The tooltip machinery (react-stately) costs tens of
 * milliseconds to load, so the client holds it back until the first screen is drawn and the late
 * features are in; every other mount (tests, overlays opened later) has it from the start.
 */
export const tooltipsReady = createStore(true);
