import { expect, it } from "vitest";
import type { PrivateLocalConnection } from "../../../../packages/client/src/local-connection.ts";
import {
  encodeRpcResponse,
  parseRpcEnvelope,
} from "../../../../packages/protocol/src/rpc-envelope.ts";
import { leavingRuntime } from "../../../../apps/sypi/src/runtime/leave.ts";

/** A guest of a runtime where someone's run is active; without `work` it is too old to say whose. */
function leaving(work?: { turns: boolean; background: boolean }) {
  return leavingRuntime({
    connection: {
      sendFrame: async (frame: Uint8Array) => {
        const { id } = parseRpcEnvelope(frame) as { id: string };
        return encodeRpcResponse(id, {
          result: { active: true, choice: null, approvalWaitMinutes: 5 },
        });
      },
      close: async () => undefined,
    } as unknown as PrivateLocalConnection,
    request: async () => {
      if (work === undefined) throw new Error("method not found");
      return { ...work, approvalWaitMinutes: null };
    },
    guest: { read: () => null, write: () => undefined },
    release: async () => undefined,
  });
}

it.each([
  { work: { turns: false, background: false }, asks: false, moves: true },
  { work: { turns: true, background: false }, asks: true, moves: false },
  { work: { turns: false, background: true }, asks: true, moves: true },
])("asks before quitting, and moves to another folder, by its own work: $work", async (c) => {
  const window = leaving(c.work);
  expect(await window.exit.state()).toMatchObject({ active: c.asks, approvalWaitMinutes: null });
  expect(await window.detach()).toMatchObject({ ok: c.moves });
});

it("asks about any work in an older runtime, and says it cannot stop this window's alone", async () => {
  const { exit } = leaving();
  expect(await exit.state()).toMatchObject({ active: true, approvalWaitMinutes: 5 });
  await expect(exit.quit("stop")).rejects.toThrow("from an older SyPi");
});
