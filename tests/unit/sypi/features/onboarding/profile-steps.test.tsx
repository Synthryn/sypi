import { describe, expect, it, vi } from "vitest";
import { freshRoot, gate, mountOnboarding, onboardingAdmin } from "./harness.tsx";
import { eventually } from "../../../../helpers/eventually.ts";
import { SPINNER } from "../testing.tsx";

type Mounted = Awaited<ReturnType<typeof mountOnboarding>>;

/** The main pane's text (stripping the left step rail column when present), folded into single spaces. */
const flat = (frame: string): string =>
  frame
    .split("\n")
    .map((line) => {
      const pipe = line.indexOf("│");
      return pipe >= 0 ? line.slice(pipe + 1) : line;
    })
    .join(" ")
    .replace(/[▐▌\s]+/gu, " ");

/** SyTUI draws this mark on a button whose action is still running. */
const allowRow = (frame: string): string =>
  frame.split("\n").find((row) => row.includes("Allow these")) ?? "";

/** A window all of an offer fits in: one press allows it. */
const tall = (admin = onboardingAdmin()): Promise<Mounted> =>
  mountOnboarding(freshRoot(), undefined, admin, undefined, { columns: 100, rows: 60 });

const forward = async (m: Mounted, times: number): Promise<void> => {
  for (let i = 0; i < times; i += 1) await m.keys("{ArrowRight}");
};

const until = (m: Mounted, text: string): Promise<void> =>
  eventually(async () => {
    await m.settle();
    expect(m.frame()).toContain(text);
  });

describe("onboarding starter and permissions", () => {
  it("says in plain lines what runs without asking, allows nothing until confirmed, then lists it", async () => {
    const m = await tall();
    await forward(m, 1);
    expect(m.frame()).toContain("Choose a starter");
    expect(m.frame()).toContain("Import a profile");
    expect(m.frame()).not.toContain("keep the profile you have");
    await m.keys("{ArrowDown}");
    await forward(m, 1);
    expect(m.frame()).toContain("Created General");
    expect(m.admin.grants.profile()).toBe("General");
    await forward(m, 2);
    const frame = flat(m.frame());
    // The offer reads src/** and edits it, and runs git: free inside src/, asking elsewhere.
    expect(frame).toContain(
      "Runs without asking: read, search, workspace_search, glob in src/, edit, write in src/, /usr/bin/git, todo, wait",
    );
    expect(frame).toContain(
      "Asks first: read, search, workspace_search, glob elsewhere, edit, write elsewhere, other commands",
    );
    expect(frame).toContain("Never runs: nothing");
    expect(frame).toContain("Risk: can change files and run git with any arguments");
    expect(frame.toLowerCase()).not.toContain("grant");
    expect(frame).toContain("Allow these");
    // The exact rules are part of what is allowed: they need no press.
    expect(frame).toContain("read/edit files glob src/**");
    expect(frame).toContain("run /usr/bin/git in .: any arguments (high risk)");
    const before = await m.admin.grants.list("General");
    expect(before.ok && before.view.grants).toEqual([]);

    await m.keys("c");
    expect(m.frame()).toContain("General allowed.");
    expect(m.frame()).not.toContain("Allow these");
    expect(m.frame()).not.toContain("glob src/**");
    await m.keys("d");
    expect(m.frame()).toContain("read/edit files glob src/**");
    await m.keys("d");
    expect(m.frame()).not.toContain("glob src/**");
    const after = await m.admin.grants.list("General");
    expect(after.ok && after.view.grants.map((g) => g.source)).toEqual(["starter", "starter"]);
  });

  it("in a 150-column window the import and permissions hints keep every key and Esc, and the buttons name c and d", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 150,
      rows: 44,
    });
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 1);
    await until(m, "Bring your settings");
    expect(m.frame()).toContain("Skip setup");
    await forward(m, 2);
    await until(m, "Allow these (c)");
    await m.keys("c");
    await until(m, "Show details (d)");
    await m.keys("d");
    expect(m.frame()).toContain("Hide details (d)");
  });

  it("on a phone the permissions buttons drop the key names", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 45,
      rows: 60,
    });
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    await until(m, "Allow these");
    expect(m.frame()).not.toContain("(c)");
    expect(m.frame()).not.toContain("(d)");
  });

  it("another preset replaces the unallowed starter profile, so the step offers what was chosen last", async () => {
    const m = await tall();
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 1);
    expect(m.admin.grants.profile()).toBe("General");
    await m.keys("{ArrowLeft}");
    await m.keys("{ArrowDown}{ArrowDown}{ArrowDown}");
    await forward(m, 1);
    expect(m.admin.grants.profile()).toBe("Planning");
    expect(m.admin.grants.discarded).toEqual(["General"]);
    await forward(m, 2);
    expect(m.frame()).toContain("● Planning");
    // On the permissions step the highlight starts on the preset in use; Space on another one swaps.
    await m.keys("{ArrowUp}");
    await m.keys(" ");
    expect(m.admin.grants.profile()).toBe("Review");
    expect(m.admin.grants.discarded).toEqual(["General", "Planning"]);
    expect(m.frame()).toContain("● Review");
    await m.keys("c");
    // Allowed: choosing a preset again keeps it, and nothing more is deleted.
    await m.keys("{ArrowUp} ");
    expect(m.admin.grants.discarded).toEqual(["General", "Planning"]);
  });

  it("Next on a starter shows it is working while the profile is made, then moves on", async () => {
    const admin = onboardingAdmin();
    const made = gate();
    const start = admin.grants.start.bind(admin.grants);
    admin.grants.start = async (name, starter) => {
      await made.promise;
      return start(name, starter);
    };
    const m = await mountOnboarding(freshRoot(), undefined, admin);
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    const nextRow = (): string =>
      m
        .frame()
        .split("\n")
        .find((row) => row.includes("Continue")) ?? "";
    expect(nextRow()).not.toMatch(SPINNER);
    await forward(m, 1);
    expect(m.frame()).toContain("Choose a starter");
    expect(nextRow()).toMatch(SPINNER);
    made.resolve();
    await until(m, "Created General");
    expect(nextRow()).not.toMatch(SPINNER);
  });

  it("Allow these shows it is working while the runtime allows them, and a second c sends nothing more", async () => {
    const admin = onboardingAdmin();
    const allowed = gate();
    const confirm = admin.grants.confirm.bind(admin.grants);
    let calls = 0;
    admin.grants.confirm = async (offer) => {
      calls += 1;
      await allowed.promise;
      return confirm(offer);
    };
    const m = await tall(admin);
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    expect(allowRow(m.frame())).not.toMatch(SPINNER);
    await m.keys("c");
    expect(allowRow(m.frame())).toMatch(SPINNER);
    await m.keys("c");
    expect(calls).toBe(1);
    allowed.resolve();
    await until(m, "General allowed.");
    expect(calls).toBe(1);
  });

  it("choosing another preset on the permissions step shows it is working while its profile is made", async () => {
    const admin = onboardingAdmin();
    const start = admin.grants.start.bind(admin.grants);
    const made = { held: false, gate: gate() };
    admin.grants.start = async (name, starter) => {
      if (made.held) await made.gate.promise;
      return start(name, starter);
    };
    const m = await mountOnboarding(freshRoot(), undefined, admin);
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    expect(m.frame()).toContain("● General");
    made.held = true;
    await m.keys("{ArrowDown} ");
    expect(m.frame()).toMatch(SPINNER);
    made.gate.resolve();
    await eventually(async () => {
      await m.settle();
      expect(m.frame()).not.toContain("● General");
    });
    expect(m.frame()).not.toMatch(SPINNER);
  });

  it("Customize switches a tool off, and the step then says it never runs", async () => {
    const m = await tall();
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    expect(m.frame()).toContain("Never runs: nothing");
    // Presets General, Review, Planning; then the sandbox and folder switches, Customize, then the tools from read down.
    await m.keys(`${"{ArrowDown}".repeat(5)} `);
    expect(m.frame()).toContain("Switch single tools on or off");
    await m.keys("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown} ");
    expect(flat(m.frame())).toContain("Never runs: write");
    expect(flat(m.frame())).toContain(
      "Runs without asking: read, search, workspace_search, glob in src/, edit in src/,",
    );
  });

  it("the sandbox row turns the command sandbox on, saved as auto, and off again", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    expect(flat(m.frame())).toContain("○ Run commands in a sandbox");
    await m.keys("{ArrowDown}{ArrowDown}{ArrowDown} ");
    expect(flat(m.frame())).toContain("● Run commands in a sandbox");
    expect(m.written()).toContain('sandbox = "auto"');
    await m.keys(" ");
    expect(flat(m.frame())).toContain("○ Run commands in a sandbox");
  });

  it("the folder row turns the question about new folders on, and off again", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    expect(flat(m.frame())).toContain("○ Ask before opening a folder for the first time");
    expect(m.written()).not.toContain("requireTrust");
    await m.keys("{ArrowDown}{ArrowDown}{ArrowDown}{ArrowDown} ");
    expect(flat(m.frame())).toContain("● Ask before opening a folder for the first time");
    expect(m.written()).toContain("requireTrust = true");
    await m.keys(" ");
    expect(flat(m.frame())).toContain("○ Ask before opening a folder for the first time");
    expect(m.written()).not.toContain("requireTrust = true");
  });

  it("Tab goes round the card's buttons without leaving it, and Escape from a button goes back", async () => {
    const m = await tall();
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    // From the key field Shift+Tab reaches the last body button, Allow these.
    await m.keys("{Shift+Tab}{Enter}");
    expect(m.frame()).toContain("General allowed.");
    const n = await mountOnboarding(freshRoot());
    await forward(n, 1);
    await n.keys("{ArrowDown}");
    await forward(n, 3);
    // Tab order: Back, Skip, Next, then the close icon, first in the card; Shift+Tab from it wraps to Next.
    await n.keys("{Tab}{Tab}{Tab}{Tab}{Shift>}{Tab}{/Shift}{Enter}");
    expect(n.frame()).toContain("Quick start");
    await n.keys("{Tab}{Escape}");
    expect(n.frame()).not.toContain("Quick start");
    expect(n.frame()).toContain("Permissions");
  });

  it("Escape on the rows goes back, and Shift+Tab from Allow these comes round to Back", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    await m.keys("{ArrowDown}{Escape}");
    expect(m.frame()).toContain("Sign in to providers");
    const n = await mountOnboarding(freshRoot());
    await forward(n, 1);
    await n.keys("{ArrowDown}");
    await forward(n, 3);
    // Up from the key field: Allow these, the close icon, Next, Skip, Back. The rows
    // are no stops; the arrows choose them.
    await n.keys(`${"{Shift>}{Tab}{/Shift}".repeat(5)}{Enter}`);
    expect(n.frame()).toContain("Sign in to providers");
    expect(n.frame()).not.toContain("TRANSCRIPT");
  });

  it("choosing no starter makes no profile and offers no permissions", async () => {
    const m = await mountOnboarding(freshRoot());
    await forward(m, 4);
    expect(m.frame()).toContain("The sandbox switch keeps commands");
    expect(m.frame()).not.toContain("Allow these");
    const listing = await m.admin.editor.list();
    expect(listing.ok && listing.profiles.map((p) => p.id)).toEqual(["default"]);
    expect(m.admin.grants.profile()).toBe("default");
  });

  it("arrows pressed while the starter profile is being made each move one step on, making one profile", async () => {
    const admin = onboardingAdmin();
    const start = admin.grants.start.bind(admin.grants);
    const held = gate();
    const starts = vi.fn<typeof start>(async (...args) => {
      await held.promise;
      return start(...args);
    });
    admin.grants.start = starts;
    const m = await mountOnboarding(freshRoot(), undefined, admin);
    await forward(m, 1);
    await m.keys("{ArrowDown}");
    await forward(m, 3);
    held.resolve();
    await until(m, "● General");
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
