import { describe, expect, it } from "vitest";
import { openPage } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";

describe("profile editor rows on a phone", () => {
  it("gives a row's value the room its label does not need", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 40, rows: 60 });
    await m.actions.run("profile.pick");
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Compact at");
    });
    const rows = m.frame().split("\n");
    // The label column is at most 55% of the window, in columns: a value is not cut to "next-req…" and
    // rows that differ in a few last letters keep them.
    expect(rows.find((row) => row.includes("Compact at"))).toMatch(/next-request/u);
    expect(rows.find((row) => row.includes("Summary prompt"))).toMatch(/Create a \w+/u);
    expect(rows.some((row) => row.includes("Read .cursor/rules"))).toBe(true);
  });
});

// Non-blank lines between the profile list and the Use button: the rule rows, and a notice when shown.
const listed = (frame: string): string[] => {
  const lines = frame.split("\n");
  const from = lines.findIndex((line) => line.includes("Alpha")) + 1;
  const to = lines.findIndex((line) => /\bUse\b/u.test(line));
  return lines.slice(from, to).filter((line) => line.trim() !== "");
};

describe("profile editor on a short, narrow desktop window", () => {
  it("shows no empty box while only keys go to the field, and every toolbar label whole", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 60, rows: 20 });
    await openPage(m);
    const frame = m.frame();
    expect(frame).not.toContain("╭");
    for (const label of [
      "New profile",
      "Portable export preview",
      "Import file",
      "Find other tools",
    ]) {
      expect(frame).toContain(label);
    }
  });
});

describe("profile editor list height", () => {
  it("gives the notice its row out of the list on a phone", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 45, rows: 60 });
    await openPage(m);
    const before = listed(m.frame()).length;
    await m.keys("x");
    const after = listed(m.frame());
    expect(after.some((line) => line.includes("Dropped the unsaved"))).toBe(true);
    expect(after.length).toBe(before);
  });
});

describe("profile editor action buttons on a phone", () => {
  it("shows every default action label whole", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 45, rows: 60 });
    await openPage(m);
    const frame = m.frame();
    for (const label of [
      "New profile",
      "Copy",
      "Import file",
      "Portable export preview",
      "Find other tools",
      "Delete",
      "Discard edits",
    ]) {
      expect(frame).toContain(label);
    }
  });
});

type OpenReply = Awaited<ReturnType<ReturnType<typeof testAdmin>["editor"]["open"]>>;
const NO_PROFILES = "The runtime holds no profiles.";
const REFUSAL = "the runtime refused to open it";

/** Runtime profiles listed, but the selected one's draft never opens: held for good, or refused. */
function undrafted(refuse: boolean) {
  const base = testAdmin();
  return {
    ...base,
    editor: {
      ...base.editor,
      open: async (): Promise<OpenReply> =>
        refuse ? { ok: false, reason: REFUSAL } : new Promise<OpenReply>(() => undefined),
    },
  } as typeof base;
}

describe("profile editor detail with profiles listed", () => {
  it.each([
    ["still opening", false],
    ["refused", true],
  ])("never says the runtime holds no profiles while the draft is %s", async (_, refuse) => {
    const m = await mountProfiles(undrafted(refuse), { columns: 45, rows: 60 });
    await m.actions.run("profile.pick");
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).toContain("Alpha");
      expect(m.frame().includes(REFUSAL)).toBe(refuse);
    });
    expect(m.frame()).not.toContain(NO_PROFILES);
  });
});
