import type { Family } from "./child-work-types.ts";

/** Background children of a run that have not finished: the ones the user's cap counts. */
export const backgroundRunning = (family: Family): number =>
  [...family.children.values()].filter(
    (entry) => entry.background === true && entry.snapshot.lifecycle !== "terminal",
  ).length;
