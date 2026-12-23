import { afterEach, describe, expect, it } from "vitest";
import { deriveTitle } from "../../../../../apps/sypi/src/features/library/auto-title.ts";
import { LIBRARY_OPEN } from "../../../../../apps/sypi/src/features/library/index.tsx";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import {
  ALT,
  CTRL,
  FakeLibrary,
  FakeRecorded,
  fixture,
  mountLibrary,
  unmountLibraries,
} from "./harness.tsx";

afterEach(unmountLibraries);

/** Sessions the catalogue has no entry for yet (revision "0"), as the runtime lists new ones. */
const fresh = (count: number) =>
  fixture(count).map((session) => ({ ...session, title: null, revision: "0" }));

describe("deriveTitle", () => {
  it("makes one trimmed line out of a multi-line message", () => {
    expect(deriveTitle("  fix the\n\n  login\tbug \n", 48)).toBe("fix the login bug");
  });

  it("cuts a long message with an ellipsis inside the length", () => {
    const title = deriveTitle("a".repeat(100), 20) ?? "";
    expect(title).toHaveLength(20);
    expect(title.endsWith("…")).toBe(true);
  });

  it("does not split an emoji and leaves an empty message untitled", () => {
    expect(deriveTitle("😀".repeat(30), 10)).toBe(`${"😀".repeat(9)}…`);
    expect(deriveTitle(" \n\t ", 48)).toBeUndefined();
  });
});

describe("automatic session titles", () => {
  it("names untitled sessions from their first message, once, through the catalogue", async () => {
    const recorded = new FakeRecorded();
    recorded.openings = { s002: "How do I\nrebase this branch?" };
    const library = new FakeLibrary(fresh(2), recorded);
    const m = await mountLibrary(library);
    await m.open();
    expect(library.updates).toEqual([
      { id: "s002", change: { title: "How do I rebase this branch?" } },
    ]);
    expect(m.frame()).toContain("How do I rebase this branch?");
    expect(m.frame()).toContain("Untitled session");
    // The title persisted with the catalogue entry: opening again reads and writes nothing.
    await m.open();
    expect(library.updates).toHaveLength(1);
    expect(recorded.openingReads.filter((id) => id === "s002")).toHaveLength(1);
  });

  it("leaves a title the user set, and a name the user cleared, alone", async () => {
    const recorded = new FakeRecorded();
    recorded.openings = { s001: "first", s002: "second", s003: "third" };
    // s001 was named by the user; s002 was renamed to nothing: it has a catalogue entry, no title.
    const sessions = fresh(3).map((session) => {
      if (session.id === "s001") return { ...session, title: "Mine", revision: "1" };
      return session.id === "s002" ? { ...session, revision: "2" } : session;
    });
    const library = new FakeLibrary(sessions, recorded);
    const m = await mountLibrary(library);
    await m.open();
    expect(library.updates).toEqual([{ id: "s003", change: { title: "third" } }]);
  });

  it("is off with its setting, and follows its length", async () => {
    const recorded = new FakeRecorded();
    recorded.openings = { s001: "a long first message about nothing" };
    const off = new FakeLibrary(fresh(1), recorded);
    const m = await mountLibrary(off);
    m.config.set(testConfig({ library: { titles: "off" } }));
    await m.open();
    expect(off.updates).toEqual([]);
    m.config.set(testConfig({ library: { autoTitleLength: 10 } }));
    await m.open();
    expect(off.updates).toEqual([{ id: "s001", change: { title: "a long fi…" } }]);
  });

  it("keeps the name on screen when a rename lands while titling is still reading", async () => {
    const recorded = new FakeRecorded();
    let release!: (text: string) => void;
    const reading = new Promise<string>((resolve) => (release = resolve));
    recorded.opening = (sessionId) => {
      recorded.openingReads.push(sessionId);
      return reading;
    };
    const library = new FakeLibrary(fresh(1), recorded);
    const m = await mountLibrary(library);
    // Opening resolves only once titling has, so it is not awaited before the release.
    const opened = m.actions.run(LIBRARY_OPEN);
    await m.settle();
    expect(recorded.openingReads).toEqual(["s001"]);
    await m.keys(CTRL("r"));
    await m.keys("Manual{Enter}");
    release("automatic");
    await opened;
    await m.settle();
    // The automatic name was computed and sent after the rename: the list keeps the user's.
    expect(library.updates.map((update) => update.change.title)).toEqual(["Manual", "automatic"]);
    expect(m.frame()).toContain("Manual");
    expect(m.frame()).not.toContain("automatic");
  });

  it("keeps a rename made after titling, also when the library is opened again", async () => {
    const recorded = new FakeRecorded();
    recorded.openings = { s001: "automatic" };
    const library = new FakeLibrary(fresh(1), recorded);
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("r"));
    await m.keys("{Backspace}".repeat(9));
    await m.keys("Manual{Enter}");
    expect(library.sessions[0]?.title).toBe("Manual");
    expect(m.frame()).toContain("Manual");
    await m.open();
    expect(m.frame()).toContain("Manual");
    expect(m.frame()).not.toContain("automatic");
  });
});

const stored = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    sequence: String(at + 1),
    role: at % 2 === 0 ? ("user" as const) : ("assistant" as const),
    text: `message number ${at + 1}`,
  }));

describe("session preview", () => {
  it("shows the last messages of the selected session beside the list on a wide screen", async () => {
    const recorded = new FakeRecorded();
    recorded.stored = { "s003/": stored(9), "s002/": stored(2) };
    const m = await mountLibrary(
      new FakeLibrary(fixture(3), recorded),
      { library: { preview: true } },
      150,
    );
    await m.open();
    expect(m.frame()).toContain("message number 9");
    expect(m.frame()).toContain("message number 4");
    expect(m.frame()).not.toContain("message number 3");
    await m.keys("{ArrowDown}");
    expect(m.frame()).toContain("message number 2");
    expect(m.frame()).not.toContain("message number 9");
  });

  it("is hidden on a narrow screen until the key shows it below the list, and toggles back", async () => {
    const recorded = new FakeRecorded();
    recorded.stored = { "s003/": stored(3) };
    const m = await mountLibrary(new FakeLibrary(fixture(3), recorded), {}, 45);
    await m.open();
    expect(m.frame()).not.toContain("message number 3");
    await m.keys(ALT("p"));
    expect(m.frame()).toContain("message number 3");
    expect(m.frame()).toContain("Session 003");
    await m.keys(ALT("p"));
    expect(m.frame()).not.toContain("message number 3");
  });

  it("says when a session has nothing stored", async () => {
    const m = await mountLibrary(
      new FakeLibrary(fixture(1), new FakeRecorded()),
      { library: { preview: true } },
      150,
    );
    await m.open();
    expect(m.frame()).toContain("This session has no stored messages");
  });
});
