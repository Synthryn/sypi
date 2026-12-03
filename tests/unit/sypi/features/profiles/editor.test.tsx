import { describe, expect, it, vi } from "vitest";
import {
  ACCOUNTS,
  COMPACTION,
  INSTRUCTIONS,
  NAME,
  PLUGINS,
  PROVIDER,
  SKILLS,
  WARNING,
  openPage,
  retype,
  row,
} from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

describe("runtime profile editor", () => {
  it("a rename stays a draft until saved, and discard drops it", async () => {
    const m = await mountProfiles();
    await openPage(m);
    expect(m.frame()).toContain("Main");
    expect(m.frame()).toContain("in use");
    await row(m, NAME);
    await retype(m, "Main", "Primary");
    expect(m.frame()).toContain("Primary");
    expect(m.frame()).toContain("unsaved");
    expect(m.admin.editor.saved("main")?.name).toBe("Main");
    await m.keys("s");
    expect(m.frame()).toContain("Saved Primary");
    expect(m.admin.editor.saved("main")?.name).toBe("Primary");
    expect(m.frame()).not.toContain("unsaved");
    await retype(m, "Primary", "Other");
    expect(m.frame()).toContain("unsaved");
    await m.keys("x");
    expect(m.frame()).toContain("Dropped the unsaved edits of Primary");
    expect(m.admin.editor.saved("main")?.name).toBe("Primary");
    expect(m.frame()).not.toContain("Other");
  });

  it("edits instructions with newlines, follows another profile, freezes and detaches, then reopens saved", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await row(m, INSTRUCTIONS);
    await retype(m, "Be brief.", "Be brief.\\nCite files.");
    expect(m.frame()).toContain("Be brief. \u21b5 Cite files.");
    expect(m.admin.editor.saved("main")?.instructions).toBe("Be brief.");
    await m.keys("f");
    await m.keys("alpha");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Review first.");
    expect(m.frame()).toContain("follows alpha");
    await m.keys("z");
    expect(m.frame()).toContain("kept copy");
    await m.keys("d");
    expect(m.frame()).toContain("own");
    expect(m.frame()).toContain("Review first.");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.instructions).toBe("Review first.");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TITLE=");
    await openPage(m);
    expect(m.frame()).toContain("Review first.");
    expect(m.frame()).not.toContain("unsaved");
  });

  it("refuses to follow an unknown profile or itself and says why", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await row(m, INSTRUCTIONS);
    await m.keys("f");
    await m.keys("nobody");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("No profile named nobody.");
    await m.keys("f");
    await m.keys("main");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("profile main cannot be followed");
    expect(m.frame()).not.toContain("follows main");
  });

  it("skills edits change only the profile in view", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await m.keys("{ArrowDown}");
    await row(m, SKILLS);
    expect(m.frame()).toContain("lint");
    await retype(m, "lint", "lint, docs");
    expect(m.frame()).toContain("lint, docs");
    await m.keys("{Tab}{ArrowUp}");
    expect(m.frame()).toContain("none");
    expect(m.frame()).not.toContain("docs");
    await m.keys("{ArrowDown}");
    expect(m.frame()).toContain("lint, docs");
    expect(m.admin.editor.saved("alpha")?.skills).toEqual(["lint"]);
  });

  it("model choices cycle in the draft and reach only the saved profile that was saved", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await row(m, PROVIDER);
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Acct A Fast");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Acct B Deep");
    expect(m.admin.editor.saved("main")?.binding).toBeUndefined();
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.binding).toEqual({ credential: "acct-b", model: "deep" });
    expect(m.admin.editor.saved("alpha")?.binding).toBeUndefined();
  });

  it("accounts and plugin settings inherit independently, and a refused change keeps the draft", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await row(m, ACCOUNTS);
    await m.keys("f");
    await m.keys("alpha");
    await m.keys("{Enter}");
    const frame = m.frame();
    expect(frame.match(/follows alpha/gu)).toHaveLength(1);
    await m.keys("{ArrowDown}");
    await m.keys("z");
    expect(m.frame()).toContain("that section follows no profile");
    expect(m.frame().match(/follows alpha/gu)).toHaveLength(1);
    await m.keys("f");
    await m.keys("alpha");
    await m.keys("{Enter}");
    expect(m.frame().match(/follows alpha/gu)).toHaveLength(2);
    await m.keys("{ArrowUp}");
    await m.keys("d");
    expect(m.frame().match(/follows alpha/gu)).toHaveLength(1);
    expect(m.admin.editor.saved("main")?.links.authReferences.kind).toBe("own");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.links.pluginConfiguration).toEqual({
      kind: "follow",
      from: "alpha",
    });
    expect(PLUGINS).toBe(ACCOUNTS + 1);
  });

  it("context settings edit, cycle and inherit in a narrow terminal", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 40 });
    await openPage(m);
    await row(m, COMPACTION);
    await m.keys("{Enter}");
    expect(m.frame()).toContain("auto");
    await m.keys("{ArrowDown}");
    await retype(m, "90", "75");
    expect(m.frame()).toContain("75");
    await m.keys("{Enter}");
    await m.keys("{Backspace}{Backspace}");
    await m.keys("lots");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("invalid");
    expect(m.admin.editor.saved("main")?.context.warningThreshold).toBe(90);
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context).toMatchObject({
      compaction: "auto",
      warningThreshold: 75,
    });
    expect(WARNING).toBe(COMPACTION + 1);
  });
});

describe("request budget rows", () => {
  it("edits the per-turn budget as a number, accepts zero and refuses a fractional value", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 60 });
    await openPage(m);
    await row(m, 11);
    expect(m.frame()).toContain("Requests per turn");
    await retype(m, "100", "0");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context.maxModelRequestsPerTurn).toBe(0);
    await m.keys("{Enter}");
    await m.keys("{Backspace}");
    await m.keys("2.5");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("invalid");
    expect(m.admin.editor.saved("main")?.context.maxModelRequestsPerTurn).toBe(0);
  });
});

describe("subagent wrap-up row", () => {
  it("edits the request count after which a subagent is told to wrap up", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 60 });
    await openPage(m);
    await row(m, 13);
    expect(m.frame()).toContain("Wrap-up after requests");
    await retype(m, "0", "20");
    await m.keys("s");
    expect(m.admin.editor.saved("main")?.context.softRequestsPerChild).toBe(20);
  });
});

describe("profile editor settings", () => {
  it("rows, labels, marks, instruction lines and the visible window are settings", async () => {
    const m = await mountProfiles();
    await openPage(m);
    expect(m.frame()).toContain("Compaction");
    m.config.set((c) => ({
      ...c,
      profileEditor: {
        ...c.profileEditor,
        rows: ["name", "skills"],
        rowName: "Title of profile",
        activeMark: "CURRENT",
        tabRuntime: "Agents",
      },
    }));
    await m.settle();
    const frame = m.frame();
    expect(frame).toContain("Title of profile");
    expect(frame).toContain("CURRENT");
    expect(frame).toContain("Agents");
    expect(frame).not.toContain("Compaction");
    expect(frame).not.toContain("Instructions");

    m.config.set((c) => ({
      ...c,
      profileEditor: {
        ...c.profileEditor,
        rows: ["name", "instructions", "skills", "provider"],
        visibleRows: 3,
      },
    }));
    await m.settle();
    expect(m.frame()).not.toContain("Model");
    await m.keys("{Tab}{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(m.frame()).toContain("Model");
    expect(m.frame()).not.toContain("Title of profile");
  });

  it("the Grants row opens the permissions of the selected profile, not the one in use", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await m.keys("{ArrowDown}");
    await m.keys("{Tab}");
    await m.keys("{ArrowDown}".repeat(37));
    await m.keys("{Enter}");
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Profile alpha");
    });
    expect(m.admin.grants.profile()).toBe("main");
  });
});
