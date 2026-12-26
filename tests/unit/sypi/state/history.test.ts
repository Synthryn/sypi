import { describe, expect, it } from "vitest";
import { createClientStore } from "../../../../apps/sypi/src/state/client-store.ts";

function store() {
  const client = createClientStore({ schedule: () => () => undefined });
  client.push(
    { type: "message.started", sessionId: "s", seq: 1, messageId: "live-1", role: "user" },
    {
      type: "block.delta",
      sessionId: "s",
      seq: 2,
      messageId: "live-1",
      blockId: "b1",
      text: "now",
    },
  );
  client.flush();
  return client;
}
const ids = (client: ReturnType<typeof store>) => client.get().entities.sessions["s"]?.messageIds;

describe("saved history ahead of the live messages", () => {
  it("leads the list, replaces older history, and leaves live messages in place", () => {
    const client = store();
    client.setHistory("s", [
      { id: "h-1", role: "user", text: "one" },
      { id: "h-2", role: "assistant", text: "two" },
    ]);
    expect(ids(client)).toEqual(["h-1", "h-2", "live-1"]);
    client.setHistory("s", [{ id: "h-2", role: "assistant", text: "two" }]);
    expect(ids(client)).toEqual(["h-2", "live-1"]);
    expect(client.get().entities.messages["h-1"]).toBeUndefined();
    expect(client.get().entities.blocks["h-1:text"]).toBeUndefined();
    client.push({
      type: "message.started",
      sessionId: "s",
      seq: 3,
      messageId: "live-2",
      role: "user",
    });
    client.flush();
    client.setHistory("s", []);
    expect(ids(client)).toEqual(["live-1", "live-2"]);
  });

  it("keeps the objects of messages that stay and skips an id a live message holds", () => {
    const client = store();
    client.setHistory("s", [{ id: "h-1", role: "user", text: "one" }]);
    const before = client.get().entities.messages["h-1"];
    client.setHistory("s", [
      { id: "h-0", role: "user", text: "zero" },
      { id: "h-1", role: "user", text: "one" },
      { id: "live-1", role: "assistant", text: "impostor" },
    ]);
    expect(client.get().entities.messages["h-1"]).toBe(before);
    expect(ids(client)).toEqual(["h-0", "h-1", "live-1"]);
    expect(client.get().entities.blocks["b1"]?.text).toBe("now");
  });

  it("changes nothing for an unknown session or an unchanged history", () => {
    const client = store();
    const start = client.get();
    client.setHistory("other", [{ id: "h", role: "user", text: "x" }]);
    expect(client.get()).toBe(start);
    client.setHistory("s", [{ id: "h-1", role: "user", text: "one" }]);
    const held = client.get();
    client.setHistory("s", [{ id: "h-1", role: "user", text: "one" }]);
    expect(client.get()).toBe(held);
  });

  it("shows a saved tool call as a card and drops the card with its message", () => {
    const client = store();
    const call = { name: "read", input: "a", output: "out", status: "done" } as const;
    client.setHistory("s", [{ id: "tool-1", role: "assistant", text: "", call }]);
    const { entities } = client.get();
    expect(ids(client)).toEqual(["tool-1", "live-1"]);
    expect(entities.messages["tool-1"]).toMatchObject({ blockIds: [], toolCallIds: ["tool-1"] });
    expect(entities.toolCalls["tool-1"]).toMatchObject({ ...call, messageId: "tool-1" });
    const held = client.get();
    client.setHistory("s", [{ id: "tool-1", role: "assistant", text: "", call }]);
    expect(client.get()).toBe(held);
    client.setHistory("s", []);
    expect(client.get().entities.toolCalls["tool-1"]).toBeUndefined();
  });
});
