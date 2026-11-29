import { describe, expect, it } from "vitest";
import { freshRoot, mountOnboarding, type Mounted } from "./harness.tsx";

const press = (m: Mounted, text: RegExp) => m.view.user.press(m.view.getByText(text));
/** Width of the outermost card: its top border is the first rounded corner drawn. */
const cardWidth = (frame: string): number =>
  frame
    .split("\n")
    .find((line) => line.includes("\u256d"))
    ?.trim().length ?? 0;
const toStep = (m: Mounted, steps: number) => m.keys("{ArrowRight}".repeat(steps));

describe("onboarding card", () => {
  it("every button of the card works with the pointer", async () => {
    const m = await mountOnboarding(freshRoot());
    await press(m, /Next/u);
    expect(m.frame()).toContain("Step 2 of 10");
    await press(m, /Back/u);
    expect(m.frame()).toContain("Step 1 of 10");
    await press(m, /^Skip$/u);
    expect(m.frame()).toContain("Step 2 of 10");
    await press(m, /Skip all/u);
    expect(m.frame()).toContain("TRANSCRIPT");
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

  it("shows where you are as progress dots, in the markers the settings name", async () => {
    const m = await mountOnboarding(
      freshRoot(
        '[onboarding]\nsteps = "welcome,theme,done"\ndotDone = "X"\ndotCurrent = "O"\ndotTodo = "-"\n',
      ),
    );
    expect(m.frame()).toContain("O - - Step 1 of 3");
    await toStep(m, 1);
    expect(m.frame()).toContain("X O - Step 2 of 3");
  });

  it("the key hints are chips and the card is as wide as the setting says", async () => {
    const wide = await mountOnboarding(freshRoot("[onboarding]\ncardWidth = 90\n"));
    expect(cardWidth(wide.frame())).toBe(90);
    expect(wide.frame()).toContain("skip step");
    const narrow = await mountOnboarding(freshRoot("[onboarding]\ncardWidth = 50\n"));
    expect(cardWidth(narrow.frame())).toBe(50);
    expect(narrow.frame()).toContain("skip all");
  });
});
