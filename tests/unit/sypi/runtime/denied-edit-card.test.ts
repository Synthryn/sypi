import { expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  createRuntimeAdapter,
  type RuntimeEntry,
} from "../../../../apps/sypi/src/runtime/adapter.ts";
import { shownApproval, startEditRun } from "../../../helpers/approval-scope.ts";
import { notification, object, result } from "../../../helpers/service-provider-rpc.ts";

it("a denied edit leaves the client one card, which says it was denied", async () => {
  const run = await startEditRun();
  try {
    const window = await run.connect("tui");
    await window.peer.openWorkspace();
    const replay = replayEventProjection(
      new TextEncoder().encode(
        `${JSON.stringify({
          kind: "snapshot",
          version: { major: 1, minor: 0 },
          identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
          cursor: "0",
          state: {
            submissions: [],
            completedStreams: [],
            waitingApprovals: [],
            runtime: "active",
          },
          recent: [],
        })}\n`,
      ),
      [],
    );
    if (replay.status !== "applied") throw new Error("test snapshot must be valid");
    const createView = (from: typeof window) => {
      const client = createClientStore({ schedule: () => () => undefined });
      const adapter = createRuntimeAdapter(client);
      return async () => {
        const opened = object(result(await from.call("client.runtime.open", {})));
        adapter.ingest({
          profile: { label: "P" },
          projection: replay.projection,
          transcript: opened["transcript"] as unknown as readonly RuntimeEntry[],
        });
        client.flush();
        return Object.values(client.get().entities.toolCalls);
      };
    };
    const show = createView(window);
    const pending = notification(window.connection, "runtime.approval.pending");
    const terminal = run.submit(window);
    await pending;
    expect(await show()).toHaveLength(1);
    await window.peer.decideApproval(await shownApproval(window), "deny");
    await terminal;
    const cards = await show();
    expect(cards).toHaveLength(1);
    expect(cards[0]).toMatchObject({ status: "failed", refused: true });
    expect(cards[0]?.input).toContain("Denied");

    // Reopened after a restart, only what was saved can draw the card.
    await run.restart();
    const reopened = await run.connect("tui-again");
    await reopened.peer.openWorkspace();
    const again = await createView(reopened)();
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ status: "failed", refused: true, input: cards[0]?.input });
  } finally {
    await run.close();
  }
});
