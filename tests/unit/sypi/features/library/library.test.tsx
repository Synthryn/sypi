import { afterEach, describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  ALT_SHIFT,
  CTRL,
  FakeLibrary,
  fixture,
  mountLibrary,
  unmountLibraries,
} from "./harness.tsx";

afterEach(unmountLibraries);

describe("session library", () => {
  it("lists 300 sessions newest first in place of the transcript", async () => {
    const m = await mountLibrary();
    await m.open();
    expect(m.frame()).not.toContain("TRANSCRIPT");
    expect(m.frame()).not.toContain("COMPOSER");
    expect(m.frame()).toContain("300 of 300");
    expect(m.rows()[0]).toContain("Session 300");
    expect(m.rows().length).toBeLessThan(30);
  });

  it("an empty library says how to start a session and draws no blank preview pane", async () => {
    const m = await mountLibrary(new FakeLibrary([]), {}, 150);
    await m.open();
    const frame = m.frame();
    expect(frame).toContain("No sessions yet");
    const sentence = frame
      .split("\n")
      .find((line) => line.includes("Start one with Ctrl+N or /new"));
    expect(sentence).toBeDefined();
    // Centred on the whole window: a preview pane would push it into the list's half.
    expect((sentence ?? "").search(/\S/u)).toBeGreaterThan(35);
  });

  it("filters by the search text", async () => {
    const m = await mountLibrary();
    await m.open();
    await m.keys("session 042");
    expect(m.frame()).toContain("1 of 300");
    expect(m.rows()).toHaveLength(1);
    expect(m.rows()[0]).toContain("Session 042");
    await m.keys("x");
    expect(m.frame()).toContain("No session matches");
  });

  it("pins the selected session to the top through the runtime", async () => {
    const library = new FakeLibrary(fixture(300));
    const m = await mountLibrary(library);
    await m.open();
    await m.keys("{ArrowDown}{ArrowDown}");
    await m.keys(CTRL("t"));
    expect(library.updates).toEqual([{ id: "s298", change: { pinned: true } }]);
    expect(m.rows()[0]).toContain("Session 298");
    expect(m.rows()[0]).toContain("⚑");
    expect(m.rows()[1]).toContain("Session 300");
  });

  it("renames through the runtime and shows the new name", async () => {
    const library = new FakeLibrary(fixture(300));
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("r"));
    await m.keys("{Backspace}".repeat(11));
    await m.keys("Release notes{Enter}");
    expect(library.updates).toEqual([{ id: "s300", change: { title: "Release notes" } }]);
    expect(library.sessions.find((s) => s.id === "s300")?.title).toBe("Release notes");
    expect(m.rows()[0]).toContain("Release notes");
  });

  it("says a refused rename once, with the reason it was refused for", async () => {
    const m = await mountLibrary(new FakeLibrary(fixture(3)));
    m.client.switchSession("unlisted");
    const result = await m.actions.run("session.rename", "Release notes");
    expect(result).toEqual({
      ok: false,
      reason: expect.stringContaining("does not list this session"),
      noted: true,
    });
  });

  it("archives out of the active view and opens a session with Enter", async () => {
    const library = new FakeLibrary(fixture(3));
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("d"));
    expect(library.updates).toEqual([{ id: "s003", change: { archived: true } }]);
    expect(m.frame()).toContain("2 of 3");
    await m.keys("{Enter}");
    expect(m.client.get().activeSessionId).toBe("s002");
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("follows its settings: title, marks and the opening order", async () => {
    const library = new FakeLibrary(fixture(3).map((s) => ({ ...s, pinned: s.id === "s001" })));
    const m = await mountLibrary(library);
    m.config.set(testConfig({ library: { title: "Chats", pinned: "PIN", order: "title" } }));
    await m.open();
    expect(m.frame()).toContain("Chats");
    expect(m.frame()).toContain("by title");
    expect(m.rows()[0]).toContain("⚑");
    expect(m.rows()[1]).toContain("Session 002");
  });

  it("lists the open profile's sessions, shows every profile's on request, and asks before switching", async () => {
    const [a, b, c] = fixture(3);
    if (a === undefined || b === undefined || c === undefined) throw new Error("fixture");
    const library = new FakeLibrary([a, { ...b, profileId: "p2" }, { ...c, profileId: null }]);
    const m = await mountLibrary(library);
    await m.open();
    // Newest first: the unplaced session and the open profile's own; the other profile's is out.
    expect(m.frame()).toContain("2 of 2");
    expect(m.frame()).toContain("this profile");
    expect(m.rows().join("\n")).not.toContain("Session 002");
    await m.keys(ALT_SHIFT("s"));
    expect(m.frame()).toContain("3 of 3");
    expect(m.frame()).toContain("all profiles");
    await m.keys("{ArrowDown}");
    expect(m.rows()[1]).toContain("Session 002");
    // Another profile's session needs a second Enter; Escape declines without closing.
    await m.keys("{Enter}");
    expect(
      m
        .frame()
        .replace(/[\u2580-\u259F\n]+/gu, " ")
        .replace(/\s+/gu, " "),
    ).toContain("opening it switches to that profile");
    expect(m.client.get().activeSessionId).not.toBe("s002");
    await m.keys("{Escape}");
    expect(m.frame()).not.toContain("opening it switches");
    expect(m.frame()).toContain("3 of 3");
    await m.keys("{Enter}");
    // The confirmation is drawn before the second Enter, as a person reads it first.
    expect(m.frame()).toContain("opening it switches");
    await m.keys("{Enter}");
    expect(m.client.get().activeSessionId).toBe("s002");
  });

  it("opens a session of the open profile on the first Enter", async () => {
    const library = new FakeLibrary(fixture(2));
    const m = await mountLibrary(library);
    await m.open();
    await m.keys("{Enter}");
    expect(m.client.get().activeSessionId).toBe("s002");
  });

  it("says so when the runtime keeps no catalogue", async () => {
    const m = await mountLibrary(null);
    await m.open();
    expect(m.frame()).toContain("This runtime keeps no session catalogue");
  });
});
