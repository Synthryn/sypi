import { describe, expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  createRuntimeAdapter,
  type RuntimeView,
} from "../../../../apps/sypi/src/runtime/adapter.ts";

const original = { submissionId: "sub-1", effectId: "effect-1" };

describe("stored original of a tool call", () => {
  it("reaches the tool call once the runtime reports it, running or finished", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const projection = {
      identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
      submissions: [],
      waitingApprovals: [],
      recent: [],
    } as unknown as RuntimeView["projection"];
    const show = (transcript: RuntimeView["transcript"]): void => {
      adapter.ingest({ profile: { label: "P" }, projection, transcript });
      client.flush();
    };
    const call = { id: "t1", kind: "tool" as const, tool: "command", content: "out" };
    show([{ ...call, status: "running" }]);
    expect(client.get().entities.toolCalls["t1"]?.original).toBeUndefined();
    show([{ ...call, status: "completed", original }]);
    expect(client.get().entities.toolCalls["t1"]).toMatchObject({ status: "done", original });
    show([{ ...call, id: "t2", status: "completed" }]);
    expect(client.get().entities.toolCalls["t2"]?.original).toBeUndefined();
  });
});
