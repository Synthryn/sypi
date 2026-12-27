import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding, type Mounted } from "./harness.tsx";

const press = (m: Mounted, text: RegExp) => m.view.user.press(m.view.getByText(text));
const toStep = (m: Mounted, steps: number) => m.keys("{ArrowRight}".repeat(steps));

describe("onboarding card", () => {
  it("every button of the card works with the pointer", async () => {
    const m = await mountOnboarding(freshRoot());
    await press(m, /Get started/u);
    expect(m.frame()).toContain("Choose a starter");
    await press(m, /Back/u);
    expect(m.frame()).toContain("Welcome to SyPi");
    await press(m, /Get started/u);
    await press(m, /^Skip$/u);
    expect(m.frame()).toContain("Bring your settings");
    await m.view.user.press(m.view.getByRole("button", { name: "Skip setup" }));
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("keeps a full-page wizard layout with the sticky footer on the bottom row on every step", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 100,
      rows: 40,
    });
    const footerRows = new Set<number>();
    for (let step = 0; step < 9; step += 1) {
      const lines = m.frame().split("\n");
      const button = lines.findIndex((line) => /\b(Continue|Get started|Open SyPi)\b/u.test(line));
      expect(button, `step ${step + 1}`).toBeGreaterThan(-1);
      footerRows.add(button);
      await m.keys("{ArrowRight}");
    }
    expect([...footerRows]).toHaveLength(1);
  });

  it("a starter card is chosen with the pointer and the keys keep working afterwards", async () => {
    const m = await mountOnboarding(freshRoot());
    await toStep(m, 1);
    await press(m, /Review/u);
    expect(m.frame()).toContain("Reading only: look through the workspace without changing it.");
    await m.keys("{ArrowUp}");
    await toStep(m, 1);
    expect(m.frame()).toContain("Created General");
  });

  it("a theme row previews that theme live", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 90,
    });
    await toStep(m, 6);
    expect(m.frame()).toContain("Choose a theme");
    await press(m, /Midnight/u);
    expect(m.app.get().themeId).toBe("midnight");
    await press(m, /Paper/u);
    expect(m.app.get().themeId).toBe("paper");
  });

  for (const columns of [120, 50]) {
    it(`lists the dark themes before the light ones at ${columns} columns`, async () => {
      const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
        columns,
        rows: 90,
      });
      await toStep(m, 6);
      const frame = m.frame();
      for (const [first, second] of [
        ["Synthryn", "Paper"],
        ["Midnight", "GitHub Light"],
      ] as const)
        expect(frame.indexOf(first), `${first} / ${second}`).toBeLessThan(frame.indexOf(second));
    });
  }

  it("up and down move within a column, left and right cross to the other on the same row", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 90,
    });
    await toStep(m, 6);
    m.app.set((s) => ({ ...s, themeId: "synthryn" }));
    await m.settle();
    await m.keys("{ArrowDown}");
    expect(m.app.get().themeId).toBe("midnight");
    await m.keys("{ArrowDown}");
    expect(m.app.get().themeId).toBe("midnight");
    await m.keys("{ArrowRight}");
    expect(m.app.get().themeId).toBe("github-light");
    await m.keys("{ArrowUp}");
    expect(m.app.get().themeId).toBe("paper");
    await m.keys("{ArrowLeft}");
    expect(m.app.get().themeId).toBe("synthryn");
    expect(m.frame()).toContain("Choose a theme");
    // Past the light column the arrow leaves the step as on every other one.
    await m.keys("{ArrowRight}{ArrowRight}");
    expect(m.frame()).toContain("Key basics");
  });

  it("shows the desktop step rail on wide viewports and Step X of N progress on narrow ones", async () => {
    const wide = await mountOnboarding(
      freshRoot('[onboarding]\nsteps = "welcome,theme,done"\n'),
      undefined,
      undefined,
      undefined,
      { columns: 100, rows: 35 },
    );
    expect(wide.frame()).toMatch(/\(1\)\s+Welcome/u);
    expect(wide.frame()).toMatch(/\s3\s+Done/u);
    expect(wide.frame()).not.toMatch(/Step \d+ of \d+/u);
    await toStep(wide, 1);
    expect(wide.frame()).toMatch(/\u2713\u258c?\s+Welcome/u);

    const narrow = await mountOnboarding(
      freshRoot('[onboarding]\nsteps = "welcome,theme,done"\n'),
      undefined,
      undefined,
      undefined,
      { columns: 60, rows: 35 },
    );
    expect(narrow.frame()).toContain("Step 1 of 3");
    await toStep(narrow, 1);
    expect(narrow.frame()).toContain("Step 2 of 3");
  });

  it("the last step offers Back and Finish but no Skip, and s does not finish it", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 40,
    });
    // How many arrows the theme step takes depends on when it is drawn, so walk until the last step shows.
    for (let i = 0; i < 12 && !m.frame().includes("Connect a provider to start"); i += 1)
      await toStep(m, 1);
    expect(m.frame()).toContain("Connect a provider to start");
    expect(m.frame()).toContain("Open SyPi");
    expect(m.frame()).toContain("Back");
    expect(m.frame()).not.toMatch(/\bSkip\b/u);
    await m.keys("s");
    expect(m.frame()).toContain("Connect a provider to start");
  });

  for (const [columns, rows] of [
    [120, 40],
    [50, 30],
  ] as const) {
    it(`every starter and the chosen one's whole description fit unscrolled at ${columns}x${rows}`, async () => {
      const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
        columns,
        rows,
      });
      await toStep(m, 1);
      await m.keys("{ArrowDown}");
      const frame = m.frame().replaceAll(/[\s\u2502\u2590\u258c]+/gu, " ");
      for (const title of ["Import a profile", "General", "Review", "Planning", "Continue"])
        expect(frame).toContain(title);
      expect(frame).toContain("Everyday work: read and edit files in the workspace");
    });
  }
});
