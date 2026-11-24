import { describe, expect, it } from "vitest";
import { createClientStore } from "../state/client-store.ts";
import { createRuntimeAdapter, type RuntimeView } from "./adapter.ts";

const projection = {
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissions: [],
  waitingApprovals: [],
  recent: [],
} as unknown as RuntimeView["projection"];

function setup() {
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  const textOf = (messageId: string): string | undefined =>
    client.get().entities.blocks[`${messageId}:text`]?.text;
  const saved = (transcript: RuntimeView["transcript"]): void => {
    adapter.ingest({ profile: { label: "P" }, projection, transcript });
    client.flush();
  };
  const live = (turn: { user?: string; assistant?: string }): void => {
    adapter.live({ sessionId: "s", submissionId: "sub", ...turn });
    client.flush();
  };
  return { client, textOf, saved, live };
}

describe("a running turn's own text", () => {
  it("shows the sent message and the reply as it grows, in that order", () => {
    const { client, textOf, live } = setup();
    live({ user: "fix the bug" });
    live({ assistant: "I will" });
    live({ assistant: "I will look at it." });
    expect(textOf("user-sub")).toBe("fix the bug");
    expect(textOf("assistant-sub")).toBe("I will look at it.");
    expect(client.get().entities.sessions["s"]?.messageIds).toEqual(["user-sub", "assistant-sub"]);
  });

  it("is replaced whole by the saved reply, even when the saved text is not a continuation", () => {
    const { textOf, saved, live } = setup();
    live({ user: "fix the bug" });
    live({ assistant: "I will look at the code first." });
    saved([
      { id: "user-sub", kind: "user", status: "completed", title: "user", content: "fix the bug" },
      {
        id: "assistant-sub",
        kind: "assistant",
        status: "completed",
        title: "assistant",
        content: "Fixed it.",
      },
    ]);
    expect(textOf("assistant-sub")).toBe("Fixed it.");
    expect(textOf("user-sub")).toBe("fix the bug");
  });
});
