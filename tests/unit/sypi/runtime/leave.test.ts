import { expect, it } from "vitest";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import type { RemoteWorkspaceSnapshot } from "../../../../packages/client/src/remote-profile-peer.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { leavingRuntime } from "../../../../apps/sypi/src/runtime/leave.ts";

/** What a guest asks and stops when the runtime's queue holds one running row, `row`. */
async function quitting(row: { clientId: string; startedFor?: string }) {
  const { clientId, startedFor } = row;
  const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };
  const execution = { profileId: "p", runId: "run", generation: "g", configRevision: "c" };
  const stopped: string[] = [];
  const { exit } = leavingRuntime({
    connection: {
      sendFrame: async (frame: Uint8Array) => {
        const { id } = parseRpcEnvelope(frame) as { id: string };
        return encodeRpcResponse(id, {
          result: { active: true, choice: null, approvalWaitMinutes: null },
        });
      },
      close: async () => undefined,
    } as unknown as PrivateLocalConnection,
    peer: {
      openWorkspace: async () =>
        ({
          activeStop: { identity, submissionId: "woken", execution, status: "active" },
        }) as unknown as RemoteWorkspaceSnapshot,
      stopSession: async (_identity, submissionId) => void stopped.push(submissionId),
    },
    request: async () => ({
      epoch: "e",
      cursor: "1",
      providerCapacity: 1,
      mode: "fifo",
      controller: null,
      pausedSessions: [],
      approvals: [],
      waitingApprovals: [],
      rows: [
        {
          scope: { identity, clientId, submissionId: "woken" },
          admissionSequence: "1",
          state: "running",
          version: "v",
          profileId: "p",
          text: "news",
          ...(startedFor === undefined ? {} : { startedFor }),
        },
      ],
    }),
    clientId: "me",
    shown: () => undefined,
    guest: { read: () => null, write: () => undefined },
    release: async () => undefined,
  });
  const { active } = await exit.state();
  await exit.quit("stop");
  return { active, stopped };
}

it.each([
  { row: { clientId: "private-user", startedFor: "me" }, mine: true },
  { row: { clientId: "private-user", startedFor: "owner" }, mine: false },
  { row: { clientId: "private-user" }, mine: false },
])("counts a turn no person sent as the work of the window that caused it: $row", async (c) => {
  expect(await quitting(c.row)).toEqual({ active: c.mine, stopped: c.mine ? ["woken"] : [] });
});
