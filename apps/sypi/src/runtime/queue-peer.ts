import { privateRuntimeQueue } from "../../../../packages/client/src/remote-profile-peer/queue-wire.ts";
import type { EventHistoryIdentity } from "../../../../packages/protocol/src/event-contract.ts";
import type { ExecutionIdentity } from "../../../../packages/protocol/src/handshake-contract.ts";
import { type createRemoteProfilePeer } from "../../../../packages/client/src/remote-profile-peer.ts";
import { createQueueSource, type QueuePort, type QueueSource, type QueueWindow } from "./queue.ts";
import type { SubagentSource } from "./subagents.ts";

/** The queue over a connected peer; `target` is the run to stop, if one is active; `self` the window. */
export function peerQueue(
  peer: ReturnType<typeof createRemoteProfilePeer>,
  subagents: SubagentSource,
  target: () =>
    | { identity: EventHistoryIdentity; submissionId: string; execution: ExecutionIdentity }
    | undefined,
  self: QueueWindow,
): QueueSource {
  const port: QueuePort = {
    mutate: (action, row) =>
      peer.mutateQueue?.(action, row) ?? Promise.reject(new Error("this runtime has no queue")),
    continue: (identity) =>
      peer.continueQueue?.(identity) ?? Promise.reject(new Error("this runtime has no queue")),
    async stopAndContinue() {
      const active = target() ?? (await peer.openWorkspace()).activeStop;
      if (active === undefined) throw new Error("nothing is running");
      source.stopping(active.identity.sessionId, active.submissionId);
      await peer.stopAndContinue?.(active.identity, active.submissionId, active.execution);
    },
  };
  const source = createQueueSource(
    port,
    (queue) => subagents.follow(queue.children ?? [], Date.now()),
    privateRuntimeQueue,
    self,
  );
  return source;
}
