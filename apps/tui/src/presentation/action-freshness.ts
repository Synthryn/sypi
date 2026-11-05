import { createContext, useContext } from "react";

/**
 * What the host knows about whether the surface an action came from is still current (its
 * context, generation and visibility). Views call `isFresh()` first in every action handler and
 * refuse the action when it is false. Outside a host that provides it, every action is fresh.
 */
export interface ActionFreshness {
  readonly isFresh: () => boolean;
}

export const ActionFreshnessContext = createContext<ActionFreshness>({ isFresh: () => true });

/** The host's freshness check for the actions the calling view registers with `useAction`. */
export function useActionFreshness(): ActionFreshness {
  return useContext(ActionFreshnessContext);
}
