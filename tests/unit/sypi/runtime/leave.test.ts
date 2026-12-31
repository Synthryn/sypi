import { expect, it } from "vitest";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { leavingRuntime } from "../../../../apps/sypi/src/runtime/leave.ts";

/** How a guest quits a runtime, an `older` one perhaps, whose queue holds one running row, `row`. */
async function quitting(row: { clientId: string; startedFor?: string }, older = false) {
  const { clientId, startedFor } = row;
  const identity = { runtimeId: "r", historyId: "h", sessionId: "s" };
  let stops = 0;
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
    request: async (method) => {
      if (method === "client.window.stop") {
        if (older) throw Object.assign(new Error("method not found"), { code: -32601 });
        stops += 1;
        return { status: "stopped" };
      }
      return {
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
      };
    },
    clientId: "me",
    guest: { read: () => null, write: () => undefined },
    release: async () => undefined,
  });
  const { active } = await exit.state();
  await exit.quit("stop");
  return { active, stops };
}

it.each([
  { row: { clientId: "private-user", startedFor: "me" }, mine: true },
  { row: { clientId: "private-user", startedFor: "owner" }, mine: false },
  { row: { clientId: "private-user" }, mine: false },
])("counts a turn no person sent as the work of the window that caused it: $row", async (c) => {
  expect(await quitting(c.row)).toEqual({ active: c.mine, stops: 1 });
});

it("says so when an older runtime cannot stop this window's work alone", async () => {
  await expect(quitting({ clientId: "me" }, true)).rejects.toThrow("from an older SyPi");
});
