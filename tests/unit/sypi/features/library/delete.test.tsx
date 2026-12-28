import { afterEach, describe, expect, it } from "vitest";
import {
  ALT_SHIFT,
  CTRL,
  FakeLibrary,
  fixture,
  mountLibrary,
  unmountLibraries,
} from "./harness.tsx";

afterEach(unmountLibraries);

const ALT = (key: string): string => `{Alt>}${key}{/Alt}`;

describe("library delete", () => {
  it("deletes the selected session only after the person confirms", async () => {
    const library = new FakeLibrary(fixture(4));
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("x"));
    expect(m.frame()).toContain("Delete Session 004?");
    expect(library.removed).toEqual([]);
    // Keeping it (Esc) leaves it listed and deletes nothing.
    await m.keys("{Escape}");
    expect(library.removed).toEqual([]);
    expect(m.rows()).toHaveLength(4);

    await m.keys(CTRL("x"));
    await m.keys("{Enter}");
    expect(library.removed).toEqual(["s004"]);
    expect(m.rows().join("\n")).not.toContain("Session 004");
    expect(m.rows()).toHaveLength(3);
  });

  it("deletes every marked session and reports the one the runtime refuses", async () => {
    const library = new FakeLibrary(fixture(4));
    library.refuseRemove.set("s003", "it is being used");
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(ALT_SHIFT("a"));
    await m.keys(CTRL("x"));
    expect(m.frame()).toContain("Delete 4 sessions?");
    await m.keys("{Enter}");
    expect(library.removed.toSorted()).toEqual(["s001", "s002", "s004"]);
    expect(m.frame()).toContain("3 deleted, 1 failed");
    expect(m.frame()).toContain("Session 003: it is being used");
    // The refused session is still listed.
    const listed = m.rows().filter((row) => /[☑☐] +Session 003/u.test(row));
    expect(listed).toHaveLength(1);
    expect(listed[0]).toContain("Session 003");
  });

  it("says where deleted text is still held, even when another deletion fails", async () => {
    const library = new FakeLibrary(fixture(3));
    library.removeNotes.set("s001", "Still in bad-1.");
    library.removeNotes.set("s002", "Still in bad-2.");
    library.refuseRemove.set("s003", "it is being used");
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(ALT_SHIFT("a"));
    await m.keys(CTRL("x"));
    await m.keys("{Enter}");
    for (const text of ["it is being used", "Still in bad-1.", "Still in bad-2."])
      expect(m.frame()).toContain(text);
  });

  it("delete all keeps pinned sessions and the open session, and always asks", async () => {
    const sessions = fixture(5).map((session) =>
      session.id === "s002" ? { ...session, pinned: true } : session,
    );
    const library = new FakeLibrary(sessions);
    const m = await mountLibrary(library, { library: { confirmDelete: false } });
    await m.open();
    m.client.switchSession("s004");
    await m.keys(ALT("x"));
    expect(m.frame()).toContain("Delete the 3 listed sessions?");
    expect(library.removed).toEqual([]);
    await m.keys("{Enter}");
    expect(library.removed.toSorted()).toEqual(["s001", "s003", "s005"]);
    expect(m.rows().join("\n")).toContain("Session 002");
    expect(m.rows().join("\n")).toContain("Session 004");
  });

  it("names the delete-all key on its button, which the cut hint line no longer shows", async () => {
    const library = new FakeLibrary(fixture(5));
    const m = await mountLibrary(library, { library: { keyDeleteAll: "alt+z" } });
    await m.open();
    await m.view.user.press(m.view.getByRole("button", { name: /^More/u }));
    await m.settle();
    expect(m.frame()).toContain("Delete all (alt+z)");
    await m.keys(ALT("z"));
    expect(m.frame()).toContain("Delete the 5 listed sessions?");
  });

  it("refuses the open session; another one is deleted at once when confirming is off", async () => {
    const library = new FakeLibrary(fixture(3));
    const m = await mountLibrary(library, { library: { confirmDelete: false } });
    await m.open();
    m.client.switchSession("s003");
    await m.keys(CTRL("x"));
    expect(library.removed).toEqual([]);
    expect(m.frame()).toContain("Session 003 is the open session");
    await m.keys("{ArrowDown}");
    await m.keys(CTRL("x"));
    expect(library.removed).toEqual(["s002"]);
  });

  it("does not offer deleting when the setting is off, but pinning still works", async () => {
    const library = new FakeLibrary(fixture(3));
    const m = await mountLibrary(library, { library: { allowDelete: false } });
    await m.open();
    await m.keys(CTRL("x"));
    await m.keys(ALT("x"));
    expect(m.frame()).not.toContain("Delete");
    expect(library.removed).toEqual([]);
    await m.keys(CTRL("t"));
    expect(library.updates).toEqual([{ id: "s003", change: { pinned: true } }]);
  });

  it("a runtime without deletion says so and keeps the session", async () => {
    const library = new FakeLibrary(fixture(2));
    (library as { remove?: unknown }).remove = undefined;
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("x"));
    expect(m.frame()).toContain("This runtime cannot delete sessions");
    expect(m.rows()).toHaveLength(2);
  });
});

describe("library pin button", () => {
  it("pins and unpins the selected session from its button, labelled for what it will do", async () => {
    const library = new FakeLibrary(fixture(3));
    const m = await mountLibrary(library);
    await m.open();
    await m.view.user.press(m.view.getByRole("button", { name: /^More/u }));
    await m.view.user.press(m.view.getByRole("button", { name: /^Pin/u }));
    await m.settle();
    expect(library.updates).toEqual([{ id: "s003", change: { pinned: true } }]);
    expect(m.rows()[0]).toContain("⚑");
    await m.view.user.press(m.view.getByRole("button", { name: /^Unpin/u }));
    await m.settle();
    expect(library.updates.at(-1)).toEqual({ id: "s003", change: { pinned: false } });
  });
});
