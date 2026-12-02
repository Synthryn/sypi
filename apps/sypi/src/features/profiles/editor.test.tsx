import { describe, expect, it, vi } from "vitest";
import { inMemoryGrants } from "../../runtime/grants.ts";
import { inMemoryProfileEditor } from "../../runtime/profile-editor-memory.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mountProfiles>>;

async function openPage(m: Mounted): Promise<void> {
  await m.actions.run("profile.pick");
  await vi.waitFor(async () => {
    await m.settle();
    expect(m.frame()).toContain("Instructions");
  });
}
/** Focus the rows and move to row `n` (0 is the name). */
async function row(m: Mounted, n: number): Promise<void> {
  await m.keys("{Tab}");
  await m.keys("{ArrowDown}".repeat(n));
}
const retype = async (m: Mounted, old: string, next: string): Promise<void> => {
  await m.keys("{Enter}");
  await m.keys("{Backspace}".repeat(old.length));
  await m.keys(next);
  await m.keys("{Enter}");
};
const NAME = 0;
const INSTRUCTIONS = 1;
const SKILLS = 2;
const PROVIDER = 3;
const ACCOUNTS = 4;
const PLUGINS = 5;
const COMPACTION = 6;
const WARNING = 7;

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

describe("draft rules", () => {
  it("creates and copies without disturbing the original draft, and tells equal names apart by id", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await row(m, INSTRUCTIONS);
    await retype(m, "Be brief.", "Unsaved words");
    await m.keys("{Tab}");
    await m.keys("c");
    await m.keys("Mirror Image");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Copied into Mirror Image");
    expect(m.admin.editor.saved("mirror-image")?.instructions).toBe("Unsaved words");
    await m.keys("{ArrowUp}");
    expect(m.frame()).toContain("Unsaved words");
    expect(m.frame()).toContain("unsaved");
    expect(m.admin.editor.saved("main")?.instructions).toBe("Be brief.");
    await m.keys("n");
    await m.keys("Mirror Image");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Created Mirror Image");
    expect(m.admin.editor.saved("mirror-image-2")?.instructions).toBe("");
    // Two profiles with one name are told apart by their ids, and a name both share cannot be followed.
    expect(m.frame()).toContain("mirror-image-2");
    await m.keys("{ArrowDown}");
    await m.keys("f");
    await m.keys("Mirror Image");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Mirror Image names more than one profile; use its id.");
    await m.keys("n");
    await m.keys("Fresh");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Created Fresh");
    expect(m.frame()).toContain("Fresh");
  });

  it("a new profile starts on the account and model of the profile in use", async () => {
    const m = await mountProfiles();
    await m.admin.editor.open("main");
    await m.admin.editor.select("main", "acct-b", "deep");
    await m.admin.editor.save("main");
    await openPage(m);
    await m.keys("n");
    await m.keys("Bound");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Created Bound");
    expect(m.admin.editor.saved("bound")?.binding).toEqual({ credential: "acct-b", model: "deep" });
  });

  it("a new profile offers starters that state their permission level; one is granted only on confirm", async () => {
    const admin = Object.assign(testAdmin(), {
      grants: inMemoryGrants({
        profile: "main",
        offer: (profileId, starter) => ({
          id: "offer-1",
          profileId,
          starter,
          workspaceId: "w",
          incarnation: "i",
          epoch: 1,
          selectors: [
            { family: "file", operations: ["read"], resource: { kind: "glob", path: "**" } },
          ],
          risk: "Reads disclose workspace data.",
        }),
      }),
    });
    const m = await mountProfiles(admin);
    await openPage(m);
    await m.keys("n");
    expect(m.frame()).toContain("Start from");
    expect(m.frame()).toContain("Blank");
    expect(m.frame()).toContain("Read-only");
    expect(m.frame()).toContain("Ask first");
    await m.keys("Careful");
    await m.keys("{ArrowDown}");
    await m.keys("{Enter}");
    expect(m.frame()).toContain("General would be allowed to");
    expect(m.frame()).toContain("Reads disclose workspace data.");
    expect(admin.grants.revoked).toEqual([]);
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Granted to");
  });

  it("deleting needs a second press and any other key withdraws it", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await m.keys("{ArrowDown}");
    await m.keys("{Delete}");
    expect(m.frame()).toContain("Delete Alpha? Press delete again to confirm");
    await m.keys("{ArrowUp}");
    expect(m.frame()).not.toContain("Press delete again");
    expect(m.frame()).toContain("Alpha");
    await m.keys("{ArrowDown}");
    await m.keys("{Delete}");
    await m.keys("{Delete}");
    expect(m.frame()).toContain("Deleted Alpha");
    expect(m.frame()).not.toContain("Alpha  ");
    expect(m.admin.editor.saved("alpha")).toBeUndefined();
    expect(m.frame()).toContain("Be brief.");
  });

  it("a save the runtime refuses keeps the draft, and the draft survives closing the page", async () => {
    const m = await mountProfiles();
    await openPage(m);
    await row(m, INSTRUCTIONS);
    await retype(m, "Be brief.", "Mine");
    m.admin.editor.external("main", { instructions: "Theirs" });
    await m.keys("s");
    expect(m.frame()).toContain("Not saved: the profile changed elsewhere; your edits are kept");
    expect(m.frame()).toContain("Mine");
    expect(m.frame()).toContain("unsaved");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("TITLE=");
    await openPage(m);
    expect(m.frame()).toContain("Mine");
    expect(m.frame()).toContain("unsaved");
    await m.keys("x");
    expect(m.frame()).toContain("Theirs");
    expect(m.admin.editor.saved("main")?.instructions).toBe("Theirs");
  });

  it("a late reply for one profile never lands on the one now in view", async () => {
    const base = testAdmin();
    let release: (() => void) | undefined;
    let renamed: Promise<unknown> | undefined;
    const slow = {
      ...base.editor,
      rename: (id: string, name: string) => {
        renamed = (async () => {
          await new Promise<void>((resolve) => (release = resolve));
          return base.editor.rename(id, name);
        })();
        return renamed;
      },
    };
    const m = await mountProfiles({ ...base, editor: slow as typeof base.editor });
    await openPage(m);
    await row(m, NAME);
    await m.keys("{Enter}");
    await m.keys("{Backspace}{Backspace}{Backspace}{Backspace}Late");
    await m.keys("{Enter}");
    await m.keys("{Tab}{ArrowDown}");
    release?.();
    await renamed;
    await m.settle();
    expect(m.frame()).toContain("Alpha");
    expect(m.frame()).toContain("Review first.");
    expect(m.frame()).not.toContain("Be brief.");
    await m.keys("{ArrowUp}");
    expect(m.frame()).toContain("Late");
    expect(m.frame()).toContain("Be brief.");
  });

  it("package settings edit by keyboard and pointer and stay a draft until saved", async () => {
    const admin = testAdmin();
    const editor = inMemoryProfileEditor({
      profiles: [
        {
          id: "main",
          name: "Main",
          body: { packages: [{ origin: "catalog", packageId: "notes", value: '"shallow"' }] },
        },
      ],
      active: "main",
    });
    const m = await mountProfiles({ ...admin, editor });
    await openPage(m);
    expect(m.frame()).toContain("Package notes");
    await m.view.user.press(m.view.getByText("Package notes"));
    await m.settle();
    await retype(m, '"shallow"', '"deep"');
    expect(m.frame()).toContain('"deep"');
    expect(editor.saved("main")?.packages[0]?.value).toBe('"shallow"');
    await m.keys("s");
    expect(editor.saved("main")?.packages[0]?.value).toBe('"deep"');
  });

  it("the footer keeps every control reachable with the longest page in a narrow terminal", async () => {
    const m = await mountProfiles(testAdmin(), { columns: 40 });
    await openPage(m);
    await row(m, 23);
    const frame = m.frame();
    // The secondary actions are icon buttons on a phone, named for assistive tools.
    for (const name of ["New profile", "Copy", "Import file", "Delete", "Close"]) {
      expect(m.view.getByRole("button", { name })).toBeDefined();
    }
    expect(frame).toContain("Save");
    expect(frame).toContain("Portable copy");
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
    await m.keys("{ArrowDown}".repeat(22));
    await m.keys("{Enter}");
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Profile alpha");
    });
    expect(m.admin.grants.profile()).toBe("main");
  });
});
