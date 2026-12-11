import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding, type Mounted } from "./harness.tsx";

const press = (m: Mounted, text: RegExp) => m.view.user.press(m.view.getByText(text));
const toStep = (m: Mounted, steps: number) => m.keys("{ArrowRight}".repeat(steps));

describe("onboarding card", () => {
  it("every button of the card works with the pointer", async () => {
    const m = await mountOnboarding(freshRoot());
    await press(m, /Next/u);
    expect(m.frame()).toContain("Choose a starter");
    await press(m, /Back/u);
    expect(m.frame()).toContain("Welcome");
    await press(m, /^Skip/u);
    expect(m.frame()).toContain("Choose a starter");
    await m.view.user.press(m.view.getByRole("button", { name: "Skip all" }));
    expect(m.frame()).toContain("TRANSCRIPT");
  });

  it("the card keeps one height on every step and its buttons sit on its bottom row", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 100,
      rows: 50,
    });
    const spans = new Set<string>();
    for (let step = 0; step < 10; step += 1) {
      const lines = m.frame().split("\n");
      const used = lines.flatMap((line, row) => (line.trim() === "" ? [] : [row]));
      const button = lines.findIndex((line) => /\b(Next|Finish)\b/u.test(line));
      const last = used.at(-1) ?? -1;
      // Below the button row only the button's own outline and the card's bottom edge: no empty
      // card rows. A row is empty when nothing is drawn between the card's two side edges.
      const below = lines.slice(button + 1, last).map((line) => line.trim().slice(1, -1).trim());
      expect(button, `step ${step + 1}`).toBeGreaterThan(-1);
      expect(below.length, `step ${step + 1}`).toBeLessThanOrEqual(1);
      expect(
        below.filter((inner) => inner === ""),
        `step ${step + 1}`,
      ).toEqual([]);
      expect(lines[last]?.trim().startsWith("\u2580"), `step ${step + 1}`).toBe(true);
      spans.add(`${used[0]}-${used.at(-1)}`);
      await m.keys("{ArrowRight}");
    }
    expect([...spans]).toHaveLength(1);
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
    const m = await mountOnboarding(freshRoot());
    await toStep(m, 6);
    expect(m.frame()).toContain("Choose a theme");
    await press(m, /Midnight/u);
    expect(m.app.get().themeId).toBe("midnight");
    await press(m, /Paper/u);
    expect(m.app.get().themeId).toBe("paper");
  });

  for (const columns of [120, 50]) {
    it(`lists dark themes on the left and light ones on the right at ${columns} columns`, async () => {
      const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
        columns,
        rows: 40,
      });
      await toStep(m, 6);
      const rows = m.frame().split("\n");
      const side = (left: string, right: string): void => {
        const line = rows.find((row) => row.includes(left)) ?? "";
        expect(line, left).toContain(right);
        expect(line.indexOf(left)).toBeLessThan(line.indexOf(right));
      };
      side("Dark", "Light");
      side("Synthryn", "Paper");
      side("Midnight", "GitHub Light");
    });
  }

  it("up and down move within a column, left and right cross to the other on the same row", async () => {
    const m = await mountOnboarding(freshRoot());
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

  it("shows where you are as progress dots, in the markers the settings name", async () => {
    const m = await mountOnboarding(
      freshRoot(
        '[onboarding]\nsteps = "welcome,theme,done"\ndotDone = "X"\ndotCurrent = "O"\ndotTodo = "-"\n',
      ),
    );
    expect(m.frame()).toContain("O - -");
    expect(m.frame()).not.toMatch(/Step \d+ of \d+/u);
    await toStep(m, 1);
    expect(m.frame()).toContain("X O -");
  });

  it("the hints are one footnote line and the card is as wide as the setting says", async () => {
    const wide = await mountOnboarding(
      freshRoot("[onboarding]\ncardWidth = 90\n"),
      undefined,
      undefined,
      undefined,
      { columns: 100, rows: 40 },
    );
    await toStep(wide, 6);
    expect(wide.frame()).toContain(
      "\u2191\u2193 choose \u00b7 \u2190\u2192 dark or light \u00b7 Esc skip all",
    );
    const narrow = await mountOnboarding(
      freshRoot("[onboarding]\ncardWidth = 50\n"),
      undefined,
      undefined,
      undefined,
      { columns: 100, rows: 40 },
    );
    await toStep(narrow, 6);
    // Esc is the last hint to go.
    expect(narrow.frame()).toContain("Esc skip all");
    expect(narrow.frame()).not.toContain("dark or light");
  });

  it("a longer button label drops a whole hint instead of cutting one", async () => {
    const m = await mountOnboarding(
      freshRoot('[onboarding]\nnext = "Carry on to the next part"\n'),
      undefined,
      undefined,
      undefined,
      { columns: 120, rows: 40 },
    );
    await toStep(m, 6);
    const footer = m
      .frame()
      .split("\n")
      .find((row) => row.includes("Carry on to the next part"));
    expect(footer).toContain("\u2191\u2193 choose \u00b7 Esc skip all");
    expect(footer).not.toContain("\u2026");
  });

  it("the last step offers Back and Finish but no Skip, and s does not finish it", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 40,
    });
    await toStep(m, 8);
    expect(m.frame()).toContain("You are set");
    expect(m.frame()).toContain("Finish");
    expect(m.frame()).toContain("Back");
    expect(m.frame()).not.toMatch(/\bSkip\b/u);
    await m.keys("s");
    expect(m.frame()).toContain("You are set");
  });

  it("the welcome step has no hint line: it has no list to move in and the buttons skip and go on", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 100,
      rows: 40,
    });
    expect(m.frame()).not.toContain("choose");
    await toStep(m, 1);
    expect(m.frame()).toContain("choose");
  });

  it("the footer is one row: Back, the key hint, one Skip naming its key, and Next", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 120,
      rows: 40,
    });
    await toStep(m, 1);
    const footer = m
      .frame()
      .split("\n")
      .filter((row) => row.includes("Back"));
    expect(footer).toHaveLength(1);
    expect(footer[0]).toMatch(/Back.*\u2191\u2193 choose.*Skip \(s\).*Next/u);
    expect(m.frame().match(/skip(?! all)/giu)).toHaveLength(1);
    await m.keys("s");
    expect(m.frame()).not.toContain("Choose a starter");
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
      for (const title of ["Import a profile", "General", "Review", "Planning", "Next"])
        expect(frame).toContain(title);
      expect(frame).toContain("Everyday work: read and edit files in the workspace");
    });
  }

  it("the key hints leave a phone-sized window, where there are no keys to press", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 45,
      rows: 40,
    });
    await toStep(m, 1);
    expect(m.frame()).not.toContain("choose");
    expect(m.frame()).not.toContain("Skip (s)");
    const row =
      m
        .frame()
        .split("\n")
        .find((line) => line.includes("\u25c9")) ?? "";
    expect(row).toContain("\u2715");
  });
});
