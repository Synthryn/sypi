import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { freshRoot, mountOnboarding, onboardingAdmin } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mountOnboarding>>;

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
/** Wait for the file read behind a preview, which finishes after the key press does. */
const until = (m: Mounted, text: string): Promise<void> =>
  vi.waitFor(async () => {
    await m.settle();
    expect(m.frame()).toContain(text);
  });
const forward = async (m: Mounted, times: number): Promise<void> => {
  for (let i = 0; i < times; i += 1) await m.keys("{ArrowRight}");
};

describe("onboarding starter and grants", () => {
  it("shows a starter's requested permissions and risk, grants nothing until confirmed, then lists them", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 1);
    expect(m.frame()).toContain("Choose a starter");
    expect(m.frame()).toContain("Import a profile");
    expect(m.frame()).not.toContain("keep the profile you have");
    await m.keys("{ArrowDown}");
    await forward(m, 1);
    expect(m.frame()).toContain("Created General");
    expect(m.admin.grants.profile()).toBe("General");
    await forward(m, 3);
    const frame = m.frame();
    expect(frame).toContain("Starter General");
    // Plain groups first; the exact rules wait until asked for.
    expect(frame).toContain("Files in your workspace");
    expect(frame).toContain("Changes things");
    expect(frame).toContain("Safe by default");
    expect(frame).not.toContain("glob src/**");
    expect(frame).toContain("Risk: can change files and run git with any arguments");
    expect(frame).toContain("Effective local grants: none until you confirm.");
    expect(frame).toContain("Allow these");
    await m.keys("d");
    expect(m.frame()).toContain("read/edit files glob src/**");
    expect(m.frame()).toContain("run /usr/bin/git in .: any arguments (high risk)");
    await m.keys("d");
    expect(m.frame()).not.toContain("glob src/**");
    const before = await m.admin.grants.list("General");
    expect(before.ok && before.view.grants).toEqual([]);

    await m.keys("c");
    expect(m.frame()).toContain("Starter grants confirmed");
    expect(m.frame()).not.toContain("Effective local grants: none");
    expect(m.frame()).not.toContain("Allow these");
    const after = await m.admin.grants.list("General");
    expect(after.ok && after.view.grants.map((g) => g.source)).toEqual(["starter", "starter"]);
  });

  it("choosing no starter makes no profile and offers no grants", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 5);
    expect(m.frame()).toContain("No starter grants requested");
    expect(m.frame()).toContain("Effective local grants: none until you confirm.");
    expect(m.frame()).not.toContain("Allow these");
    const listing = await m.admin.editor.list();
    expect(listing.ok && listing.profiles.map((p) => p.id)).toEqual(["default"]);
    expect(m.admin.grants.profile()).toBe("default");
  });

  it("stays on the starter step and says why when the runtime refuses it", async () => {
    const admin = onboardingAdmin();
    admin.grants.start = () => Promise.resolve({ ok: false, reason: "profile limit reached" });
    const m = await mountOnboarding(freshRoot(), undefined, admin);
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 1);
    expect(m.frame()).toContain("profile limit reached");
    expect(m.frame()).toContain("Choose a starter");
  });

  it("the starters offered and every label of the steps are settings", async () => {
    const m = await mountOnboarding(
      freshRoot(
        '[onboarding]\nstarters = "Review"\nstarterReviewLabel = "Read-only"\nstarterName = "{starter} desk"\ngrantsConfirm = "Allow these"\ngrantsTitle = "What may happen"\n',
      ),
    );
    await forward(m, 1);
    expect(m.frame()).toContain("Read-only");
    expect(m.frame()).not.toContain("Planning");
    await m.keys("{ArrowDown}");
    await forward(m, 1);
    expect(m.frame()).toContain("Created Review desk");
    await forward(m, 3);
    expect(m.frame()).toContain("What may happen");
    expect(m.frame()).toContain("Allow these");
  });
});

describe("onboarding import", () => {
  const file = (text: string): string => {
    const dir = mkdtempSync(join(tmpdir(), "sypi-first-run-"));
    scratch.push(dir);
    const path = join(dir, "notes.md");
    writeFileSync(path, text);
    return path;
  };
  const toImport = async (m: Mounted): Promise<void> => {
    await forward(m, 2);
    expect(m.frame()).toContain("Bring your settings");
  };

  it("previews an outside file, cancels with Escape, then confirms an independent copy", async () => {
    const path = file("Always run the formatter.");
    const m = await mountOnboarding(freshRoot());
    await toImport(m);
    await m.view.user.keyboard(path);
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    expect(m.frame()).toContain("instruction file");
    await m.keys("{Escape}");
    expect(m.frame()).toContain("Import cancelled");
    expect(m.frame()).toContain("Bring your settings");
    expect(m.admin.transfer.imported).toEqual([]);

    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    await m.keys("{Enter}");
    await until(m, "Imported Imported");
    expect(m.admin.transfer.imported.map((i) => i.name)).toEqual(["Imported"]);
    expect(m.admin.transfer.imported[0]?.view.document.instructions.text).toBe(
      "Always run the formatter.",
    );
    expect(m.frame()).toContain("Imported Imported");
    expect(readFileSync(path, "utf8")).toBe("Always run the formatter.");
    const listing = await m.admin.editor.list();
    expect(listing.ok && listing.profiles.map((p) => p.id)).toContain("imported");
  });

  it("keeps a refusal on screen with its reason so the path can be corrected", async () => {
    const path = file("Use tabs.");
    const m = await mountOnboarding(freshRoot());
    await toImport(m);
    await m.view.user.keyboard("/no/such/file.md");
    await m.keys("{Enter}");
    await until(m, "choose a readable instruction file");
    expect(m.frame()).not.toContain("Nothing committed");
    expect(m.frame()).toContain("Bring your settings");
    await m.keys("{Backspace}".repeat("/no/such/file.md".length));
    await m.view.user.keyboard(path);
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
  });

  it("an empty path goes on to the next step, and the profile name an import makes is a setting", async () => {
    const m = await mountOnboarding(freshRoot('[onboarding]\nimportName = "From elsewhere"\n'));
    await toImport(m);
    await m.keys("{Enter}");
    expect(m.frame()).toContain("Sign in to a provider");
    await m.keys("{ArrowLeft}");
    await m.view.user.keyboard(file("Be kind."));
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    await m.keys("{Enter}");
    await until(m, "Imported From elsewhere");
    expect(m.admin.transfer.imported[0]?.name).toBe("From elsewhere");
  });
});
