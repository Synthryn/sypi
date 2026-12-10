import { describe, expect, it, vi } from "vitest";
import { freshRoot, mountOnboarding, onboardingAdmin } from "./harness.tsx";

type Mounted = Awaited<ReturnType<typeof mountOnboarding>>;

const forward = async (m: Mounted, times: number): Promise<void> => {
  for (let i = 0; i < times; i += 1) await m.keys("{ArrowRight}");
};

const until = (m: Mounted, text: string): Promise<void> =>
  vi.waitFor(async () => {
    await m.settle();
    expect(m.frame()).toContain(text);
  });

describe("onboarding starter and permissions", () => {
  it("shows a starter's requested permissions and risk, allows nothing until confirmed, then lists them", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 1);
    expect(m.frame()).toContain("Choose a starter");
    expect(m.frame()).toContain("Import a profile");
    expect(m.frame()).not.toContain("keep the profile you have");
    await m.keys("{ArrowDown}");
    await forward(m, 1);
    expect(m.frame()).toContain("Created General");
    expect(m.admin.grants.profile()).toBe("General");
    await forward(m, 2);
    const frame = m.frame();
    expect(frame).toContain("Starter General");
    // Plain groups first; the exact rules wait until asked for.
    expect(frame).toContain("Files in your workspace");
    expect(frame).toContain("Changes things");
    expect(frame).toContain("Safe by default");
    expect(frame).not.toContain("glob src/**");
    expect(frame).toContain("Risk: can change files and run git with any arguments");
    expect(frame).toContain("Allowed now: nothing until you confirm.");
    expect(frame.toLowerCase()).not.toContain("grant");
    expect(frame).toContain("Allow these");
    await m.keys("d");
    expect(m.frame()).toContain("read/edit files glob src/**");
    expect(m.frame()).toContain("run /usr/bin/git in .: any arguments (high risk)");
    await m.keys("d");
    expect(m.frame()).not.toContain("glob src/**");
    const before = await m.admin.grants.list("General");
    expect(before.ok && before.view.grants).toEqual([]);

    await m.keys("c");
    expect(m.frame()).toContain("Permissions allowed.");
    expect(m.frame()).not.toContain("Allowed now: nothing");
    expect(m.frame()).not.toContain("Allow these");
    const after = await m.admin.grants.list("General");
    expect(after.ok && after.view.grants.map((g) => g.source)).toEqual(["starter", "starter"]);
  });

  it("choosing no starter makes no profile and offers no permissions", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 4);
    expect(m.frame()).toContain("This starter asks for no permissions.");
    expect(m.frame()).toContain("Allowed now: nothing until you confirm.");
    expect(m.frame()).not.toContain("Allow these");
    const listing = await m.admin.editor.list();
    expect(listing.ok && listing.profiles.map((p) => p.id)).toEqual(["default"]);
    expect(m.admin.grants.profile()).toBe("default");
  });

  it("arrows pressed while the starter profile is being made each move one step on, making one profile", async () => {
    const admin = onboardingAdmin();
    const start = admin.grants.start.bind(admin.grants);
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const starts = vi.fn<typeof start>(async (...args) => (await held, start(...args)));
    admin.grants.start = starts;
    const m = await mountOnboarding(freshRoot(), undefined, admin);
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    release();
    await until(m, "Starter General");
    expect(starts).toHaveBeenCalledTimes(1);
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
    await forward(m, 2);
    expect(m.frame()).toContain("What may happen");
    expect(m.frame()).toContain("Allow these");
  });
});
