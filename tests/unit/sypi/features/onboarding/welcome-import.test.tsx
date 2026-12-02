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

describe("onboarding welcome", () => {
  it("any key ends the animation without moving on; the next key does", async () => {
    const m = await mountOnboarding(freshRoot("", true));
    expect(m.frame()).toContain("Welcome");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Welcome");
    expect(m.frame()).not.toContain("Choose a starter");
    await m.keys("{ArrowRight}");
    expect(m.frame()).toContain("Choose a starter");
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
