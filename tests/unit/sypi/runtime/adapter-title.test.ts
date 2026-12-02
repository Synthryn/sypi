import { describe, expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  createRuntimeAdapter,
  type RuntimeView,
} from "../../../../apps/sypi/src/runtime/adapter.ts";

describe("what a saved tool call says about itself", () => {
  it("never shows the call id the runtime titles an unreadable call with, but keeps a named tool's title", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const projection = {
      identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
      submissions: [],
      waitingApprovals: [],
      recent: [],
    } as unknown as RuntimeView["projection"];
    adapter.ingest({
      profile: { label: "P" },
      projection,
      transcript: [
        { id: "a", kind: "tool", status: "completed", title: "call_9f3a", content: "" },
        {
          id: "b",
          kind: "tool",
          status: "completed",
          tool: "plugin",
          title: "subagents · Scout: completed",
          content: "",
        },
      ],
    });
    client.flush();
    const calls = client.get().entities.toolCalls;
    expect([calls["a"]?.name, calls["a"]?.input]).toEqual(["tool", ""]);
    expect([calls["b"]?.name, calls["b"]?.input]).toEqual([
      "plugin",
      "subagents · Scout: completed",
    ]);
  });
});
