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

const user = {
  id: "user-sub",
  kind: "user",
  status: "completed",
  title: "you",
  content: "go",
} as const;
const text = (id: string, status: "running" | "completed", content: string) =>
  ({ id, kind: "assistant", status, title: "assistant", content }) as const;
const round = (sequence: number, content: string) =>
  text(`segment-sub-${sequence}`, "completed", content);
const reply = (status: "running" | "completed", content: string) =>
  text("assistant-sub", status, content);
const tool = (call: string) =>
  ({
    id: `tool-sub-${call}`,
    kind: "tool",
    status: "completed",
    title: call,
    content: "",
    tool: "read",
  }) as const;

function setup() {
  const client = createClientStore({ schedule: () => () => undefined });
  const adapter = createRuntimeAdapter(client);
  /** The assistant's texts as the transcript shows them, top to bottom. */
  const shown = (): string[] => {
    const { entities } = client.get();
    return (entities.sessions["s"]?.messageIds ?? []).flatMap((id) => {
      const said = entities.blocks[`${id}:text`]?.text ?? "";
      return entities.messages[id]?.role === "assistant" && said !== "" ? [said] : [];
    });
  };
  const saved = (...rows: RuntimeView["transcript"]): void => {
    adapter.ingest({ profile: { label: "P" }, projection, transcript: [user, ...rows] });
    client.flush();
  };
  const live = (assistant: string): void => {
    adapter.live({ sessionId: "s", submissionId: "sub", assistant });
    client.flush();
  };
  return { shown, saved, live };
}

describe("a running row beside the live reply", () => {
  it("does not take words back when it is older than the reply", () => {
    const { shown, saved, live } = setup();
    live("First I look around.");
    saved(reply("running", "First I"));
    expect(shown()).toEqual(["First I look around."]);
  });

  it("starts the next round whole when that round begins with the same words", () => {
    const { shown, saved, live } = setup();
    live("Let me look");
    saved(round(2, "Let me look"), tool("1"), reply("running", "Let me look again"));
    expect(shown()).toEqual(["Let me look", "Let me look again"]);
  });
});

describe("progress that arrives after its round was saved", () => {
  it("is not shown a second time", () => {
    const { shown, saved, live } = setup();
    saved(round(2, "First I look around."), tool("1"));
    live("First I");
    live("First I look around.");
    expect(shown()).toEqual(["First I look around."]);
    live("Now the todo list.");
    expect(shown()).toEqual(["First I look around.", "Now the todo list."]);
  });

  it("is not shown again when only part of the round had streamed", () => {
    const { shown, saved, live } = setup();
    live("First");
    saved(round(2, "First I look around."), tool("1"));
    live("First I look");
    expect(shown()).toEqual(["First I look around."]);
  });

  it("does not replace the saved reply", () => {
    const { shown, saved, live } = setup();
    saved(round(2, "Let me read it."), reply("completed", "All done."));
    live("Let me read");
    expect(shown()).toEqual(["Let me read it.", "All done."]);
  });
});

describe("the closing reply", () => {
  it("stands once when it was read as a round before the turn had ended", () => {
    const { shown, saved, live } = setup();
    live("First.");
    saved(round(2, "First."), tool("1"));
    live("All");
    saved(round(2, "First."), tool("1"), round(5, "All done."));
    saved(round(2, "First."), tool("1"), reply("completed", "All done."));
    expect(shown()).toEqual(["First.", "All done."]);
  });
});
