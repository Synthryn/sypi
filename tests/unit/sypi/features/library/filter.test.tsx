import { afterEach, describe, expect, it } from "vitest";
import { testConfig } from "../../../../../apps/sypi/src/testing/settings.ts";
import { FakeLibrary, FakeRecorded, fixture, mountLibrary, unmountLibraries } from "./harness.tsx";
import { parseFilter } from "../../../../../apps/sypi/src/features/library/filter.ts";

afterEach(unmountLibraries);

function world() {
  const recorded = new FakeRecorded();
  recorded.matchingIds["work/"] = ["s002", "s004"];
  recorded.matchingIds["/completed"] = ["s001", "s002"];
  recorded.matchingIds["work/completed"] = ["s002"];
  const sessions = fixture(5).map((session) => ({ ...session, pinned: session.id === "s004" }));
  return { recorded, library: new FakeLibrary(sessions, recorded) };
}

describe("recorded session filters", () => {
  it("lists the sessions recorded under a profile, asking the runtime once per filter", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    await m.open();
    await m.keys("profile:work");
    expect(recorded.filters).toEqual([{ profileId: "work", state: null }]);
    expect(m.frame()).toContain("2 of 5");
    expect(m.rows().map((row) => row.match(/Session \d{3}/u)?.[0])).toEqual([
      "Session 004",
      "Session 002",
    ]);
    await m.keys("{Backspace}");
    expect(m.frame()).toContain("0 of 5");
    await m.keys("{Backspace}".repeat(11));
    expect(m.frame()).toContain("5 of 5");
  });

  it("combines profile, state and the title words", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    await m.open();
    await m.keys("state:completed");
    expect(m.frame()).toContain("2 of 5");
    await m.keys(" profile:work");
    expect(recorded.filters.at(-1)).toEqual({ profileId: "work", state: "completed" });
    expect(m.frame()).toContain("1 of 5");
    expect(m.rows()[0]).toContain("Session 002");
    await m.keys(" nothing");
    expect(m.frame()).toContain("No session matches");
  });

  it("filters on the pinned flag without asking the runtime", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    await m.open();
    await m.keys("is:pinned");
    expect(m.frame()).toContain("1 of 5");
    expect(m.rows()[0]).toContain("Session 004");
    expect(recorded.filters).toEqual([]);
  });

  it("says why when the runtime cannot filter, and lists nothing", async () => {
    const { recorded, library } = world();
    recorded.failFilter = "storage busy";
    const m = await mountLibrary(library);
    await m.open();
    await m.keys("state:terminal");
    expect(m.frame()).toContain("Could not filter saved sessions: storage busy");
    expect(m.frame()).toContain("0 of 5");
    const bare = await mountLibrary(new FakeLibrary(fixture(3)));
    await bare.open();
    await bare.keys("profile:x");
    expect(
      bare
        .frame()
        .replace(/[\u2580-\u259F\n]+/gu, " ")
        .replace(/\s+/gu, " "),
    ).toContain("this runtime cannot filter saved sessions");
  });

  it("keeps a filter word it cannot use as part of the title search", () => {
    const words = testConfig().library;
    expect(parseFilter("state:later notes", words)).toMatchObject({
      text: "state:later notes",
      state: undefined,
    });
    expect(parseFilter("profile: is:pinned x", words)).toMatchObject({
      text: "profile: x",
      pinned: true,
    });
  });

  it("follows the filter words the settings spell", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library, {
      library: { filterProfile: "who:", filterPinned: "fav", filtering: "WAIT" },
    });
    await m.open();
    await m.keys("who:work");
    expect(recorded.filters).toEqual([{ profileId: "work", state: null }]);
    expect(m.frame()).toContain("2 of 5");
    await m.keys("{Backspace}".repeat(8));
    await m.keys("fav");
    expect(m.frame()).toContain("1 of 5");
  });
});
