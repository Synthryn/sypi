import type { EventHistoryIdentity } from "../../../protocol/src/event-contract.ts";
import type { PrivateRuntimeCommandState } from "../../../runtime/src/service/application/types.ts";
import type { ExecutionIdentity } from "../../../protocol/src/handshake-contract.ts";
import { resultObject } from "./wire.ts";
import { privateRuntimeQueue, stopAcknowledged } from "./queue-wire.ts";
import { privateRuntimeCommandState } from "./command-wire.ts";
import type { PeerContext } from "./peer-context.ts";
import type { RemoteProfilePeerWithTransfer } from "../remote-profile-peer.ts";

export function queueMethods(
  ctx: PeerContext,
): Pick<
  RemoteProfilePeerWithTransfer,
  | "followQueue"
  | "mutateQueue"
  | "continueQueue"
  | "stopAndContinue"
  | "getCommandState"
  | "stopSession"
> {
  const { call } = ctx;
  return {
    async followQueue(queue) {
      const result = resultObject(
        await call("client.queue.follow", { epoch: queue.epoch, cursor: queue.cursor }),
      );
      if (result["status"] === "resync-required") {
        const next = privateRuntimeQueue(result["snapshot"]);
        const missing = queue.rows.filter(
          (known) =>
            !next.rows.some(
              (row) =>
                row.scope.clientId === known.scope.clientId &&
                row.scope.submissionId === known.scope.submissionId &&
                row.scope.identity.runtimeId === known.scope.identity.runtimeId &&
                row.scope.identity.historyId === known.scope.identity.historyId &&
                row.scope.identity.sessionId === known.scope.identity.sessionId,
            ),
        );
        const reconciled = [];
        for (const row of missing) {
          const receipt = await call("client.queue.read", { scope: row.scope });
          if (receipt !== null)
            reconciled.push(...privateRuntimeQueue({ ...next, rows: [receipt] }).rows);
        }
        const followed = resultObject(
          await call("client.queue.follow", { epoch: next.epoch, cursor: next.cursor }),
        );
        if (followed["status"] !== "following") throw new Error("Queue follow unavailable");
        return { ...next, rows: [...next.rows, ...reconciled] };
      }
      if (result["status"] !== "following") throw new Error("Queue follow unavailable");
      return queue;
    },
    async mutateQueue(action, row) {
      await call(`client.queue.${action}`, { scope: row.scope, expectedVersion: row.version });
      return privateRuntimeQueue(await call("client.queue.snapshot", {}));
    },
    async continueQueue(identity) {
      return privateRuntimeQueue(
        await call("client.queue.continue", identity === undefined ? {} : { identity }),
      );
    },
    async stopAndContinue(identity, submissionId, execution) {
      const result = await call("client.session.stopAndContinue", {
        identity,
        submissionId,
        execution,
      });
      if (!stopAcknowledged(result, identity, submissionId, execution))
        throw new Error("private runtime returned an invalid stop acknowledgement");
    },
    async getCommandState(): Promise<PrivateRuntimeCommandState> {
      return privateRuntimeCommandState(await call("client.command.state.get", {}));
    },
    async stopSession(
      identity: EventHistoryIdentity,
      submissionId: string,
      execution: ExecutionIdentity,
    ): Promise<void> {
      const result = await call("client.session.stop", { identity, submissionId, execution });
      if (!stopAcknowledged(result, identity, submissionId, execution))
        throw new Error("private runtime returned an invalid stop acknowledgement");
    },
  };
}
