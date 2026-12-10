import { afterEach, describe, expect, it } from "vitest";
import type {
  AdmissionRow,
  SavedMessageHit,
} from "../../../../../apps/sypi/src/runtime/control.ts";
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

const row = (submissionId: string, sequence: string, completed: boolean): AdmissionRow => ({
  submissionId,
  profileId: "work",
  sequence,
  completed,
});

const hit = (sessionId: string, submissionId: string, excerpt: string): SavedMessageHit => ({
  sessionId,
  submissionId,
  sequence: "2",
  kind: "assistant",
  excerpt,
});

/** Three sessions; the newest has three saved admissions, which the fake lists two to a page. */
function world() {
  const recorded = new FakeRecorded();
  recorded.admissionRows["s003"] = [
    row("sub-c", "30", true),
    row("sub-b", "20", false),
    row("sub-a", "10", true),
  ];
  recorded.previews["sub-b"] = ["profile: work", "completion: incomplete"];
  recorded.stored["s003/sub-a"] = [
    { sequence: "1", role: "user", text: "first ever question" },
    { sequence: "2", role: "assistant", text: "first ever answer" },
  ];
  recorded.stored["s002/sub-m"] = [
    { sequence: "2", role: "assistant", text: "a monad is a monoid" },
  ];
  recorded.hits = [
    hit("s002", "sub-m", "a monad is a monoid"),
    hit("s001", "sub-x", "monad transformers stack"),
    hit("s003", "sub-y", "monads again"),
  ];
  const library = new FakeLibrary(fixture(3), recorded);
  return { recorded, library };
}

describe("saved admission browser", () => {
  it("lists the selected session's admissions page by page", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("o"));
    expect(m.frame()).toContain("Admissions of Session 003");
    expect(m.frame()).toContain("#30  completed  work");
    expect(m.frame()).toContain("#20  incomplete  work");
    expect(m.frame()).not.toContain("#10");
    await m.keys("{PageDown}");
    expect(m.frame()).toContain("#10  completed  work");
    expect(recorded.admissionReads).toEqual([undefined, "2"]);
    await m.keys("{Escape}");
    expect(m.frame()).toContain("3 of 3");
  });

  it("previews an admission's metadata once, without changing the open session", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    m.client.switchSession("live");
    await m.open();
    await m.keys(CTRL("o"));
    await m.keys("{ArrowDown}");
    await m.keys(ALT("p"));
    expect(m.frame()).toContain("completion: incomplete");
    await m.keys(ALT("p"));
    expect(m.frame()).not.toContain("completion: incomplete");
    await m.keys(ALT("p"));
    expect(m.frame()).toContain("completion: incomplete");
    expect(recorded.previewReads).toEqual(["sub-b"]);
    expect(m.client.get().activeSessionId).toBe("live");
  });

  it("says when the runtime has no metadata for an admission", async () => {
    const { library } = world();
    const m = await mountLibrary(library, { library: { previewUnavailable: "NO META" } });
    await m.open();
    await m.keys(CTRL("o"));
    await m.keys(ALT("p"));
    expect(m.frame()).toContain("NO META");
  });

  it("opens a chosen older admission read-only and reads it only once", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    m.client.switchSession("live");
    await m.open();
    await m.keys(CTRL("o"));
    await m.keys("{PageDown}");
    await m.keys("{Enter}");
    expect(m.client.get().activeSessionId).toBe("s003#sub-a");
    const texts = Object.values(m.client.get().entities.blocks).map((block) => block.text);
    expect(texts).toEqual(["first ever question", "first ever answer"]);
    expect(m.frame()).toContain("TRANSCRIPT");
    await m.open();
    await m.keys(CTRL("o"));
    await m.keys("{PageDown}");
    await m.keys("{Enter}");
    expect(recorded.messageReads).toEqual(["s003/sub-a"]);
  });

  it("stays in the browser and says why when the admission has no stored messages", async () => {
    const { library } = world();
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("o"));
    await m.keys("{Enter}");
    expect(m.frame()).toContain("that session has no stored messages");
    expect(m.client.get().activeSessionId).toBeUndefined();
  });

  it("says so when the session has no saved admissions or the runtime keeps none", async () => {
    const { library } = world();
    const none = await mountLibrary(library, { library: { admissionsEmpty: "NOTHING SAVED" } });
    await none.open();
    await none.keys("{ArrowDown}");
    await none.keys(CTRL("o"));
    expect(none.frame()).toContain("NOTHING SAVED");
    const bare = await mountLibrary(new FakeLibrary(fixture(2)));
    await bare.open();
    await bare.keys(CTRL("o"));
    expect(bare.frame()).toContain("this runtime keeps no saved admissions");
  });

  it("follows the row, name and key settings", async () => {
    const { library } = world();
    const m = await mountLibrary(library, {
      library: {
        keyAdmissions: "ctrl+g",
        admissionRow: "{profile}/{sequence}/{completion}",
        incomplete: "UNFINISHED",
        admissionsTitle: "History of {title}",
      },
    });
    await m.open();
    await m.keys(CTRL("g"));
    expect(m.frame()).toContain("History of Session 003");
    expect(m.frame()).toContain("work/30/completed");
    expect(m.frame()).toContain("work/20/UNFINISHED");
  });
});

describe("saved-message search", () => {
  it("finds messages across sessions, opens one, and returns to its session", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("f"));
    expect(m.frame()).toContain("Saved messages");
    await m.keys("monad");
    expect(recorded.searches.at(-1)).toBe("monad");
    expect(m.frame()).toContain("assistant  a monad is a monoid");
    expect(m.frame()).toContain("monad transformers stack");
    expect(m.frame()).not.toContain("monads again");
    await m.keys("{PageDown}");
    expect(m.frame()).toContain("monads again");
    await m.keys("{ArrowUp}{ArrowUp}");
    await m.keys("{Enter}");
    expect(m.client.get().activeSessionId).toBe("s002#sub-m");
    expect(m.frame()).toContain("TRANSCRIPT");
    // The library comes back on the session the hit belonged to.
    await m.open();
    await m.keys(CTRL("o"));
    expect(m.frame()).toContain("Admissions of Session 002");
  });

  it("shows nothing for an old query's answer that arrives after a newer one", async () => {
    const { recorded, library } = world();
    const m = await mountLibrary(library);
    await m.open();
    await m.keys(CTRL("f"));
    let release!: () => void;
    recorded.searchGate = new Promise((resolve) => {
      release = resolve;
    });
    await m.keys("monads");
    recorded.searchGate = undefined;
    await m.keys("{Backspace}");
    release();
    await m.settle();
    expect(m.frame()).toContain("a monad is a monoid");
    expect(m.frame()).not.toContain("monads again");
  });

  it("says when nothing matches and returns to the sessions on Escape", async () => {
    const { library } = world();
    const m = await mountLibrary(library, { library: { searchEmpty: "NOTHING FOUND" } });
    await m.open();
    await m.keys(CTRL("f"));
    await m.keys("zzz");
    expect(m.frame()).toContain("NOTHING FOUND");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("3 of 3");
  });

  it("follows the hit template and kind names", async () => {
    const { library } = world();
    const m = await mountLibrary(library, {
      library: { searchHit: "[{kind}] {session}: {excerpt}", assistantKind: "bot" },
    });
    await m.open();
    await m.keys(CTRL("f"));
    await m.keys("monad");
    expect(m.frame()).toContain("[bot] Session 002: a monad is a monoid");
  });
});
