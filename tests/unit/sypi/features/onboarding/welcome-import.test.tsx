import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inMemoryTransfer } from "../../../../../apps/sypi/src/runtime/profile-transfer.ts";
import { freshRoot, mountOnboarding, onboardingAdmin, type Mounted } from "./harness.tsx";

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const until = (m: Mounted, text: string): Promise<void> =>
  vi.waitFor(async () => {
    await m.settle();
    expect(m.frame()).toContain(text);
  });

/** A 5 s welcome, started: this terminal never answers the graphics probe, so the intro waits out its 2.5 s grace first. */
async function playing(): Promise<Mounted> {
  const m = await mountOnboarding(freshRoot("[onboarding]\nintroMs = 5000\n", true));
  await new Promise((done) => setTimeout(done, 2600));
  await m.settle();
  return m;
}

describe("onboarding welcome", () => {
  it("a key while the art is still moving ends the animation without moving on; the next key does", async () => {
    const m = await playing();
    expect(m.frame()).toContain("Welcome");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Welcome");
    expect(m.frame()).not.toContain("Choose a starter");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
  });

  it("a key once the art has finished moving moves on, though the curve's tail still runs", async () => {
    const real = performance.now.bind(performance);
    let ahead = 0;
    const clock = vi.spyOn(performance, "now").mockImplementation(() => real() + ahead);
    try {
      const m = await playing();
      ahead = 4000; // 80% of the time: past every span of the art, short of the end
      await until(m, "\u2501".repeat(24)); // the next frame has drawn the finished rule
      await m.keys("{ArrowRight}");
      expect(m.frame()).toContain("Choose a starter");
    } finally {
      clock.mockRestore();
    }
  });

  it("reduced motion shows the finished welcome and the first key moves on", async () => {
    const m = await mountOnboarding(freshRoot());
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
  });

  it("a zero-length intro is the same as none", async () => {
    const m = await mountOnboarding(freshRoot("[onboarding]\nintroMs = 0\n", true));
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
  });
});

describe("onboarding starter choice", () => {
  it("the blank choice is an import on a first run and keeps the profile when run again", async () => {
    const first = await mountOnboarding(freshRoot());
    await first.keys("{ArrowRight}");
    expect(first.frame()).toContain("Import a profile");
    expect(first.frame()).not.toContain("Keep my current profile");
    const again = await mountOnboarding(freshRoot("[onboarding]\ndone = true\n"));
    await again.actions.run("onboarding.run");
    await again.settle();
    await again.view.user.press(again.view.getByText(/Next/u));
    expect(again.frame()).toContain("Keep my current profile");
    expect(again.frame()).not.toContain("Import a profile");
  });

  it("each card says how much it asks for and who it is for", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 60,
    });
    await m.keys("{ArrowRight}");
    const frame = m.frame();
    for (const line of ["Edits files", "Read only", "Notes only", "Nothing granted"])
      expect(frame).toContain(line);
    expect(frame).toContain("The safest way to try SyPi");
  });
});

describe("onboarding import: files found on this machine", () => {
  const machine = () => {
    const root = mkdtempSync(join(tmpdir(), "sypi-found-"));
    scratch.push(root);
    const home = join(root, "home");
    const project = join(root, "project");
    mkdirSync(join(home, ".codex"), { recursive: true });
    mkdirSync(project, { recursive: true });
    writeFileSync(join(home, ".codex", "AGENTS.md"), "Prefer small commits.");
    writeFileSync(join(project, "AGENTS.md"), "Run the tests.");
    return { home, project };
  };
  const mount = async () => {
    const admin = { ...onboardingAdmin(), transfer: inMemoryTransfer({}, undefined, machine()) };
    const m = await mountOnboarding(freshRoot(), undefined, admin, undefined, {
      columns: 100,
      rows: 50,
    });
    await m.keys("{ArrowRight}{ArrowRight}");
    await until(m, "Found on this computer");
    return m;
  };

  it("lists what was found, picks with the keys and previews the picked files together", async () => {
    const m = await mount();
    expect(m.frame()).toContain("~/.codex/AGENTS.md");
    await m.keys("{ArrowDown}");
    await m.keys(" ");
    expect(m.frame()).toContain("Preview 1 picked");
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
    expect(m.frame()).toContain("Confirm import");
  });

  it("a typed folder narrows the list, and previewing it unpicked asks for a pick", async () => {
    const m = await mount();
    await m.view.user.keyboard("~/.codex/");
    await m.settle();
    expect(m.frame()).toContain("Found in ~/.codex/");
    expect(m.frame()).not.toContain("Run the tests");
    await m.keys("{Enter}");
    await until(m, "pick the files to bring over");
    await m.keys("{ArrowDown}");
    await m.keys(" ");
    await m.keys("{Enter}");
    await until(m, "Nothing committed");
  });

  it("clicking a found file picks it", async () => {
    const m = await mount();
    await m.view.user.press(m.view.getByText(/\.codex\/AGENTS/u));
    expect(m.frame()).toContain("Preview 1 picked");
  });
});
