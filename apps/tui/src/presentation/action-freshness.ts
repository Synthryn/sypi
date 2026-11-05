import { createContext, useContext } from "react";

<<<<<<< ours
/**
 * What the host knows about whether the surface an action came from is still current (its
 * context, generation and visibility). Views call `isFresh()` first in every action handler and
 * refuse the action when it is false. Outside a host that provides it, every action is fresh.
 */
=======
/** Whether the host still presents the context a view's action belongs to. */
>>>>>>> theirs
export interface ActionFreshness {
  isFresh(): boolean;
}

export const ActionFreshnessContext = createContext<ActionFreshness>({ isFresh: () => true });

<<<<<<< ours
/** The host's freshness check for the actions the calling view registers with `useAction`. */
=======
>>>>>>> theirs
export function useActionFreshness(): ActionFreshness {
  return useContext(ActionFreshnessContext);
}
