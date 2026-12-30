import { describe, expect, it } from "vitest";
import { replayEventProjection } from "../../../../packages/protocol/src/event-projection.ts";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import { createRuntimeAdapter } from "../../../../apps/sypi/src/runtime/adapter.ts";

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

const tool = (id: string, status: "completed" | "unknown", name: string) => ({
  id,
  kind: "tool" as const,
  status,
  tool: name,
  content: "",
});

describe("an approval waiting for an edit", () => {
  it("links a waiting approval to its edit when the edit's row arrives after the approval", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const empty = projection();
    const read = tool("tool-1", "completed", "read");
    const edit = tool("tool-2", "unknown", "edit");
    const show = (transcript: readonly (typeof read)[]) => {
      adapter.ingest({
        profile: { label: "P" },
        projection: empty,
        transcript,
        waitingElsewhere: ["ap-1"],
      });
      client.flush();
    };
    show([read]);
    expect(client.get().entities.approvals["ap-1"]?.toolCallId).toBeUndefined();
    show([read, edit]);
    expect(client.get().entities.approvals["ap-1"]?.toolCallId).toBe("tool-2");
  });

  it("shows the details the runtime gives now, not only the first ones", () => {
    const client = createClientStore({ schedule: () => () => undefined });
    const adapter = createRuntimeAdapter(client);
    const empty = projection();
    const show = (text: string) => {
      adapter.ingest({
        profile: { label: "P" },
        projection: empty,
        transcript: [],
        waitingElsewhere: ["ap-1"],
        approvalDetails: { "ap-1": { tool: "edit", arguments: text, scope: "" } },
      });
      client.flush();
      return client.get().entities.approvals["ap-1"];
    };
    const first = show("path: a.ts");
    expect(show("path: a.ts")).toBe(first);
    expect(show("path: b.ts")?.detail?.arguments).toBe("path: b.ts");
  });
});
