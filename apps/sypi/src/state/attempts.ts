import { createStore } from "./create-store.ts";

/** Counts action runs: an overlay that failed and was closed draws again on the next one. */
export const attempts = createStore(0);
