import { describe, expect, it } from "vitest";
import { toolFacts } from "../../../../../apps/sypi/src/features/context-menu/items-tool.ts";
import { currentFile } from "../../../../../apps/sypi/src/features/panes/model.ts";
import { timelineOf } from "../../../../../apps/sypi/src/features/session-replay/model.ts";
import { createClientStore } from "../../../../../apps/sypi/src/state/client-store.ts";

const S = "s1";

// A read that ran, then a read that was refused: its saved text is the refusal heading, not a path.
function session() {
  const client = createClientStore({ schedule: () => () => undefined });
  client.switchSession(S);
  let seq = 0;
  const at = () => ({ sessionId: S, seq: ++seq });
  client.push(
    { ...at(), type: "message.started", messageId: "a", role: "assistant" },
    {
      ...at(),
      type: "toolcall.started",
      messageId: "a",
      toolCallId: "ran",
      name: "read",
      input: '{"path":"b.txt"}',
    },
    { ...at(), type: "toolcall.finished", toolCallId: "ran", ok: true },
    {
      ...at(),
      type: "toolcall.started",
      messageId: "a",
      toolCallId: "denied",
      name: "read",
      input: "Denied \u00b7 Read a.txt",
      refused: true,
    },
    { ...at(), type: "toolcall.finished", toolCallId: "denied", ok: false },
  );
  client.flush();
  return client;
}

describe("a refused read", () => {
  it("is not the current file; the latest read that ran is", () => {
    expect(currentFile(session())).toBe("b.txt");
  });

  it("offers no file to open from its menu", () => {
    const client = session();
    const facts = (toolCallId: string) =>
      toolFacts(client, { kind: "tool", payload: { toolCallId } });
    expect(facts("denied")).toMatchObject({ kind: "plugin", file: "" });
    expect(facts("ran")).toMatchObject({ kind: "read", file: "b.txt" });
  });

  it("names no file in the replay timeline", () => {
    const events = timelineOf(session().get().entities, S);
    const of = (toolCallId: string) => events.find((e) => e.toolCallId === toolCallId)?.file;
    expect(of("denied")).toBe("");
    expect(of("ran")).toBe("b.txt");
  });
});
