import { describe, expect, it, vi } from "vitest";
import { textOf } from "../../../../helpers/edge-text.ts";
import { inMemoryGrants } from "../../../../../apps/sypi/src/runtime/grants.ts";
import { inMemoryProfileEditor } from "../../../../../apps/sypi/src/runtime/profile-editor-memory.ts";
import { INSTRUCTIONS, NAME, openPage, retype, row } from "./editor-kit.ts";
import { mountProfiles, testAdmin } from "./harness.tsx";

describe("draft rules", () => {
  it("opens the grants view on a tap of the Permissions row, with no key after it", async () => {
    const m = await mountProfiles(testAdmin());
    await openPage(m);
    await m.keys("{Tab}");
    await m.keys("{ArrowDown}".repeat(60));
    const at = m
      .frame()
      .split("\n")
      .findIndex((line) => line.includes("Permissions"));
    expect(at, m.frame()).toBeGreaterThan(-1);
    const column = (m.frame().split("\n")[at] ?? "").indexOf("Permissions") + 1;
    await m.view.user.pointer({ row: at, column, action: "down" });
    await m.view.user.pointer({ row: at, column, action: "up" });
    await m.settle();
    expect(m.frame()).toContain("Refresh permissions");
  }, 60_000);

  it("reads the catalog again when the runtime attaches after the page opened on the stand-in", async () => {
    const listeners = new Set<() => void>();
    const admin = testAdmin();
    const real = admin.editor;
    let standIn = true;
    const refusing = {
      ok: false,
      reason: "this runtime does not manage profiles",
      conflict: false,
    };
    admin.editor = new Proxy(real, {
      get: (target, key, self) =>
        standIn && typeof target[key as keyof typeof target] === "function"
          ? () => Promise.resolve(refusing)
          : Reflect.get(target, key, self),
    });
    const m = await mountProfiles(admin, {
      onAttach: (listener) => (listeners.add(listener), () => listeners.delete(listener)),
    });
    await m.actions.run("profile.pick");
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("holds no profiles");
    });
    standIn = false;
    for (const listener of listeners) listener();
    await vi.waitFor(async () => {
      await m.settle();
      expect(m.frame()).toContain("Instructions");
    });
  });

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
    await m.view.user.press(m.view.getByText(textOf("Package notes")));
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
    await row(m, 43);
    const frame = m.frame();
    // The secondary actions are icon buttons on a phone, named for assistive tools.
    for (const name of ["New profile", "Copy", "Import file", "Delete", "Close"]) {
      expect(m.view.getByRole("button", { name })).toBeDefined();
    }
    expect(frame).toContain("Save");
    expect(frame).toContain("Portable copy");
  });
});
