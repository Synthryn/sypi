import type { HostRequest } from "./effects.ts";

/** An open hold on the plugin's host; release it when the thing that needed the host awake is gone. */
export interface KeepAliveHold {
  /** Lets the host stop for idleness again once no other hold is open. Calling it again does nothing. */
  release(): Promise<void>;
}

/**
 * Keeps the plugin's host from stopping for idleness until the returned hold is released (or the
 * host exits: a hold never outlives the worker that took it). A host that sits idle is stopped, and
 * whatever the plugin kept in memory goes with it, so hold the host while detached children, listening
 * servers or in-memory state that cannot be rebuilt are in play. `reason` (1-128 bytes) names why.
 */
export async function keepAlive(
  request: HostRequest,
  instanceId: string,
  reason: string,
): Promise<KeepAliveHold> {
  const { holdId } = await request("host.keepAlive", { instanceId, reason });
  let released: Promise<void> | undefined;
  return {
    release: () =>
      (released ??= request("host.keepAlive.release", { instanceId, holdId }).then(
        () => undefined,
      )),
  };
}
