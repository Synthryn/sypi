import { afterEach, describe, expect, it } from "vitest";
import { SESSION_RENAME } from "../../../../../apps/sypi/src/features/library/index.tsx";
import { FakeLibrary, fixture, mountLibrary, unmountLibraries } from "./harness.tsx";

afterEach(unmountLibraries);

const opening = (sessionId: string, text: string) =>
  [
    { type: "session.opened" as const, sessionId, seq: 1, title: "" },
    { type: "message.started" as const, sessionId, seq: 2, messageId: "u1", role: "user" as const },
    { type: "block.delta" as const, sessionId, seq: 3, messageId: "u1", blockId: "u1:t", text },
  ] as const;

const notices = (m: Awaited<ReturnType<typeof mountLibrary>>): string[] => {
  m.client.flush();
  const state = m.client.get();
  return Object.values(state.entities.messages)
    .filter((message) => message.role === "system")
    .map((message) => message.blockIds.map((id) => state.entities.blocks[id]?.text ?? "").join(""));
};

describe("/rename", () => {
  it("renames the active session to the given name and says so", async () => {
    const library = new FakeLibrary(fixture(3));
    const m = await mountLibrary(library);
    m.emit(...opening("s002", "hello"));
    m.client.switchSession("s002");
    expect(await m.actions.run(SESSION_RENAME, "  Release plan  ")).toMatchObject({ ok: true });
    expect(library.updates).toEqual([{ id: "s002", change: { title: "Release plan" } }]);
    expect(notices(m)).toContain("Session renamed to Release plan");
  });

  it("bare /rename names the session from its first message again, even if it was named", async () => {
    const library = new FakeLibrary(fixture(3));
    const m = await mountLibrary(library, { library: { titles: "local" } });
    m.emit(...opening("s002", "How do I\nrebase this branch onto main?"));
    m.client.switchSession("s002");
    expect(await m.actions.run(SESSION_RENAME, "")).toMatchObject({ ok: true });
    expect(library.updates).toEqual([
      { id: "s002", change: { title: "How do I rebase this branch onto main?" } },
    ]);
  });

  it("says there is nothing to name yet for a session with no message, and changes nothing", async () => {
    const library = new FakeLibrary(fixture(3));
    const m = await mountLibrary(library);
    m.emit({ type: "session.opened", sessionId: "s002", seq: 1, title: "" });
    m.client.switchSession("s002");
    expect(await m.actions.run(SESSION_RENAME, "")).toMatchObject({ ok: false });
    expect(library.updates).toEqual([]);
    expect(notices(m)).toContain("Nothing to name yet: send a message first.");
  });

  it("reports the runtime's refusal", async () => {
    const library = new FakeLibrary(fixture(3));
    library.refuse.set("s002", "the session changed elsewhere");
    const m = await mountLibrary(library);
    m.emit({ type: "session.opened", sessionId: "s002", seq: 1, title: "" });
    m.client.switchSession("s002");
    expect(await m.actions.run(SESSION_RENAME, "Mine")).toMatchObject({ ok: false });
    expect(notices(m)).toContain("Could not rename: the session changed elsewhere");
  });
});
