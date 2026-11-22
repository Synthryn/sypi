import { afterEach, describe, expect, it } from "vitest";
import type {
  LibraryChange,
  LibraryControl,
  LibraryResult,
  LibrarySession,
  RuntimeControl,
} from "../../runtime/control.ts";
import { testConfig } from "../../testing/settings.ts";
import { mountFeature } from "../testing.tsx";
import { LIBRARY_OPEN, libraryFeature } from "./index.tsx";

const CTRL = (key: string): string => `{Control>}${key}{/Control}`;
const pad = (n: number): string => String(n).padStart(3, "0");

/** A catalogue the test owns: updates apply to `sessions` and bump the revision, like the runtime. */
class FakeLibrary implements LibraryControl {
  readonly updates: { id: string; change: LibraryChange }[] = [];
  sessions: LibrarySession[];
  constructor(sessions: LibrarySession[]) {
    this.sessions = sessions;
  }
  list = (): Promise<readonly LibrarySession[]> => Promise.resolve(this.sessions);
  update = (session: LibrarySession, change: LibraryChange): Promise<LibraryResult> => {
    this.updates.push({ id: session.id, change });
    const next = { ...session, ...change, revision: String(Number(session.revision) + 1) };
    this.sessions = this.sessions.map((item) => (item.id === session.id ? next : item));
    return Promise.resolve({ ok: true, session: next });
  };
}

const fixture = (count: number): LibrarySession[] =>
  Array.from({ length: count }, (_, index) => ({
    id: `s${pad(index + 1)}`,
    title: `Session ${pad(index + 1)}`,
    pinned: false,
    archived: false,
    sequence: String(index + 1),
    revision: "1",
  }));

const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const undo of unmounts.splice(0)) await undo();
});

async function mountLibrary(library: LibraryControl | null = new FakeLibrary(fixture(300))) {
  const control = { library: library ?? undefined } as unknown as RuntimeControl;
  const m = await mountFeature(libraryFeature({ control }), ["transcript", "composer"], {
    before: ({ slots }) => {
      slots.declare("transcript", () => <span>TRANSCRIPT</span>);
      slots.declare("composer", () => <span>COMPOSER</span>);
    },
  });
  unmounts.push(() => m.view.unmount());
  const keys = async (text: string): Promise<void> => {
    await m.view.user.keyboard(text);
    await m.settle();
  };
  const open = async (): Promise<void> => {
    await m.actions.run(LIBRARY_OPEN);
    await m.settle();
  };
  /** Screen lines that list a session, top to bottom. */
  const rows = (): string[] =>
    m.view
      .frame()
      .split("\n")
      .filter((line) => /Session \d{3}|Release notes/u.test(line));
  return { ...m, keys, open, rows, frame: () => m.view.frame() };
}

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
    expect(m.rows()[0]).toContain("pinned");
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
    expect(m.rows()[0]).toContain("PIN");
    expect(m.rows()[1]).toContain("Session 002");
  });

  it("says so when the runtime keeps no catalogue", async () => {
    const m = await mountLibrary(null);
    await m.open();
    expect(m.frame()).toContain("This runtime keeps no session catalogue");
  });

  it("opens and moves through 300 sessions in under 100 ms a step", async () => {
    const m = await mountLibrary();
    const started = performance.now();
    await m.open();
    const steps = [performance.now() - started];
    for (let step = 0; step < 30; step++) {
      const before = performance.now();
      await m.keys("{ArrowDown}");
      steps.push(performance.now() - before);
    }
    expect(m.rows().some((row) => row.includes("Session 270"))).toBe(true);
    expect(Math.max(...steps)).toBeLessThan(100);
  });
});
