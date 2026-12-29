import { describe, expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";
import {
  createRuntimeAdapter,
  type RuntimeView,
} from "../../../../apps/sypi/src/runtime/adapter.ts";

const projection = {
  identity: { runtimeId: "rt", historyId: "h", sessionId: "s" },
  submissions: [],
  waitingApprovals: [],
  recent: [],
} as unknown as RuntimeView["projection"];

const tool = (id: string) =>
  ({ id, kind: "tool", status: "completed", title: id, content: "", tool: "read" }) as const;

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
  return { client, adapter, textOf, saved, live };
}

describe("a running turn's own text", () => {
  it("takes back a sent message the runtime refused, and only that one", () => {
    const { client, adapter, textOf, live } = setup();
    adapter.live({ sessionId: "s", submissionId: "kept", user: "first" });
    live({ user: "second" });
    client.withdraw("s", "user-sub");
    expect(client.get().entities.sessions["s"]?.messageIds).toEqual(["user-kept"]);
    expect(textOf("user-sub")).toBeUndefined();
    expect(textOf("user-kept")).toBe("first");
    // The same ID sent again shows again.
    live({ user: "second" });
    expect(textOf("user-sub")).toBe("second");
  });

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

  it("places saved tool rows ahead of the reply that already streamed", () => {
    const { client, saved, live } = setup();
    live({ user: "update the notes" });
    live({ assistant: "The change is complete." });
    saved([
      {
        id: "user-sub",
        kind: "user",
        status: "completed",
        title: "you",
        content: "update the notes",
      },
      tool("tool-1"),
      tool("tool-2"),
      {
        id: "assistant-sub",
        kind: "assistant",
        status: "completed",
        title: "assistant",
        content: "The change is complete.",
      },
    ]);
    expect(client.get().entities.sessions["s"]?.messageIds).toEqual([
      "user-sub",
      "tool-1",
      "tool-2",
      "assistant-sub",
    ]);
  });
});

const round = (sequence: number, content: string) =>
  ({
    id: `segment-sub-${sequence}`,
    kind: "assistant",
    status: "completed",
    title: "assistant",
    content,
  }) as const;

describe("text a running turn wrote before a tool call", () => {
  const user = {
    id: "user-sub",
    kind: "user",
    status: "completed",
    title: "you",
    content: "tidy up",
  } as const;
  it("stands as its own row once saved, and the live reply restarts empty for the next round", () => {
    const { client, textOf, saved, live } = setup();
    live({ user: "tidy up" });
    live({ assistant: "First I look around." });
    saved([user, round(2, "First I look around."), tool("tool-1")]);
    expect(textOf("segment-sub-2")).toBe("First I look around.");
    expect(textOf("assistant-sub")).toBe("");
    live({ assistant: "Now the todo list." });
    expect(textOf("assistant-sub")).toBe("Now the todo list.");
    expect(client.get().entities.sessions["s"]?.messageIds).toEqual([
      "user-sub",
      "segment-sub-2",
      "tool-1",
      "assistant-sub",
    ]);
  });

  it("leaves the live reply alone when it is not the text that was saved", () => {
    const { textOf, saved, live } = setup();
    live({ user: "tidy up" });
    live({ assistant: "A later round already streaming." });
    saved([user, round(2, "First I look around."), tool("tool-1")]);
    expect(textOf("assistant-sub")).toBe("A later round already streaming.");
  });
});

const reply = (status: "running" | "completed" | "failed", content: string) =>
  ({ id: "assistant-sub", kind: "assistant", status, title: "assistant", content }) as const;

describe("a reply joined while it streams", () => {
  const user = {
    id: "user-sub",
    kind: "user",
    status: "completed",
    title: "you",
    content: "tidy up",
  } as const;
  it("follows later progress and ends as the saved reply, in one row", () => {
    const { client, textOf, saved, live } = setup();
    saved([user, reply("running", "First I")]);
    live({ assistant: "First I look around." });
    expect(textOf("assistant-sub")).toBe("First I look around.");
    saved([user, reply("completed", "Done.")]);
    expect(textOf("assistant-sub")).toBe("Done.");
    expect(client.get().entities.sessions["s"]?.messageIds).toEqual(["user-sub", "assistant-sub"]);
  });

  it("gives up the half round it was joined in once that round is saved", () => {
    const { client, textOf, saved, live } = setup();
    saved([user, reply("running", "First I")]);
    saved([user, round(2, "First I look around."), tool("tool-1")]);
    expect(textOf("assistant-sub")).toBe("");
    live({ assistant: "Now the todo list." });
    expect(textOf("assistant-sub")).toBe("Now the todo list.");
    expect(client.get().entities.sessions["s"]?.messageIds).toEqual([
      "user-sub",
      "segment-sub-2",
      "tool-1",
      "assistant-sub",
    ]);
  });

  it("is replaced by what an interrupted draft kept", () => {
    const { client, textOf, saved, live } = setup();
    saved([user, reply("running", "Half of")]);
    live({ assistant: "Half of an answer, and more" });
    saved([user, reply("failed", "Half of an answer")]);
    expect(textOf("assistant-sub")).toBe("Half of an answer");
    expect(client.get().entities.sessions["s"]?.messageIds).toEqual(["user-sub", "assistant-sub"]);
  });
});
