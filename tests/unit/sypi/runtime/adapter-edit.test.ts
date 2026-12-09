import { describe, expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  createRuntimeAdapter,
  type RuntimeEntry,
} from "../../../../apps/sypi/src/runtime/adapter.ts";

const projection = () => {
  const replay = replayEventProjection(
    new TextEncoder().encode(
      `${JSON.stringify({
        kind: "snapshot",
        version: { major: 1, minor: 0 },
        identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
        cursor: "0",
        state: { submissions: [], completedStreams: [], waitingApprovals: [], runtime: "active" },
        recent: [],
      })}\n`,
    ),
    [],
  );
  if (replay.status !== "applied") throw new Error("test snapshot must be valid");
  return replay.projection;
};

describe("an edit card across the call's life", () => {
  it("takes the diff its saved call carries once the call finishes, not the stub seen in flight", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const show = (transcript: readonly RuntimeEntry[]) => {
      adapter.ingest({ profile: { label: "P" }, projection: projection(), transcript });
      client.flush();
    };
    const flying: RuntimeEntry = {
      id: "tool-9",
      kind: "tool",
      status: "running",
      title: "effect-9",
      content: "Tool result · outcome unknown",
      tool: "edit",
      input: "{}",
    };
    show([flying]);
    expect(client.get().entities.toolCalls["tool-9"]?.input).toBe("{}");
    const diff = "--- a.ts\n+++ a.ts\n@@ -1,0 +1,1 @@\n+export {};";
    const input = JSON.stringify({ path: "a.ts", diff });
    show([{ ...flying, status: "completed", content: "a.ts · +1 / -0 · collapsed diff", input }]);
    expect(client.get().entities.toolCalls["tool-9"]).toMatchObject({ status: "done", input });
  });

  it("an edit first read with no outcome yet shows its result when the next snapshot has it", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const show = (transcript: readonly RuntimeEntry[]) => {
      adapter.ingest({ profile: { label: "P" }, projection: projection(), transcript });
      client.flush();
    };
    const unknown: RuntimeEntry = {
      id: "tool-8",
      kind: "tool",
      status: "unknown",
      title: "effect-8",
      content: "Tool result · outcome unknown",
      tool: "edit",
      input: "{}",
    };
    show([unknown]);
    expect(client.get().entities.toolCalls["tool-8"]?.status).toBe("unknown");
    const input = JSON.stringify({ path: "a.ts", diff: "@@ -1,0 +1,1 @@\n+export {};" });
    show([{ ...unknown, status: "completed", content: "a.ts · +1 / -0 · collapsed diff", input }]);
    expect(client.get().entities.toolCalls["tool-8"]).toMatchObject({
      status: "done",
      input,
      output: "a.ts · +1 / -0 · collapsed diff",
    });
  });

  it("names a call first read between leaving flight and its outcome being saved", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const show = (transcript: readonly RuntimeEntry[]) => {
      adapter.ingest({ profile: { label: "P" }, projection: projection(), transcript });
      client.flush();
    };
    const nameless: RuntimeEntry = {
      id: "tool-7",
      kind: "tool",
      status: "unknown",
      title: "effect-7",
      content: "Tool result · outcome unknown",
    };
    show([nameless]);
    const input = JSON.stringify({ path: "@git/diff" });
    show([{ ...nameless, status: "failed", content: "needs a read grant", tool: "read", input }]);
    expect(client.get().entities.toolCalls["tool-7"]).toMatchObject({
      name: "read",
      input,
      status: "failed",
    });
  });

  it("ties a waiting approval to the edit that has no outcome yet, so its card can say it waits", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const done: RuntimeEntry = {
      id: "tool-1",
      kind: "tool",
      status: "completed",
      title: "effect-1",
      content: "a.ts · +1 / -0 · collapsed diff",
      tool: "edit",
      input: "{}",
    };
    const waiting: RuntimeEntry = {
      id: "tool-2",
      kind: "tool",
      status: "unknown",
      title: "effect-2",
      content: "Tool result · outcome unknown",
      tool: "edit",
      input: "{}",
    };
    adapter.ingest({
      profile: { label: "P" },
      projection: projection(),
      transcript: [done, waiting],
      waitingElsewhere: ["a1"],
    });
    client.flush();
    expect(client.get().entities.approvals["a1"]?.toolCallId).toBe("tool-2");
  });
});
