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
    await press(m, /^Skip$/u);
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
      expect(button, `step ${step + 1}`).toBe(used.at(-1));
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

  it("a theme card previews that theme live", async () => {
    const m = await mountOnboarding(freshRoot());
    await toStep(m, 7);
    expect(m.frame()).toContain("Choose a theme");
    await press(m, /midnight/u);
    expect(m.app.get().themeId).toBe("midnight");
    await press(m, /paper/u);
    expect(m.app.get().themeId).toBe("paper");
  });

  it("the theme chips stack as a list on a phone, none stranded alone on a wrapped row", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 40,
      rows: 60,
    });
    await toStep(m, 7);
    const themes = ["synthryn", "paper", "midnight", "mono", "forest", "ember", "slate"];
    const rows = m.frame().split("\n");
    const shown = themes.filter((theme) => rows.some((row) => row.includes(theme)));
    expect(shown.length).toBeGreaterThanOrEqual(3);
    for (const theme of shown) {
      const line = rows.find((row) => row.includes(theme)) ?? "";
      expect(
        themes.filter((other) => line.includes(other)),
        theme,
      ).toEqual([theme]);
    }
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
      {
        columns: 100,
        rows: 40,
      },
    );
    await toStep(wide, 1);
    const line =
      wide
        .frame()
        .split("\n")
        .find((row) => row.includes("skip step")) ?? "";
    expect(line).toContain("\u2191\u2193 choose \u00b7 s skip step");
    const narrow = await mountOnboarding(
      freshRoot("[onboarding]\ncardWidth = 50\n"),
      undefined,
      undefined,
      undefined,
      {
        columns: 100,
        rows: 40,
      },
    );
    await toStep(narrow, 1);
    expect(narrow.frame()).toContain("s skip step");
  });

  it("the welcome step has no hint line: it has no list to move in and the buttons skip and go on", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 100,
      rows: 40,
    });
    expect(m.frame()).not.toContain("skip step");
    await toStep(m, 1);
    expect(m.frame()).toContain("skip step");
  });

  it("the key hints leave a phone-sized window, where there are no keys to press", async () => {
    const m = await mountOnboarding(freshRoot(), undefined, undefined, undefined, {
      columns: 45,
      rows: 40,
    });
    await toStep(m, 1);
    expect(m.frame()).not.toContain("skip step");
    const row =
      m
        .frame()
        .split("\n")
        .find((line) => line.includes("\u25c9")) ?? "";
    expect(row).toContain("\u2715");
  });
});
