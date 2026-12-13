import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { freshRoot, mountOnboarding } from "./harness.tsx";

// The welcome's rule grows to 24 cells over the intro: its length tells how far the intro has run.
const RULE_FULL = 24;
const ruleCells = (frame: string): number => (frame.match(/\u2501/gu) ?? []).length;

/** The animation clock: it stands still unless a test moves it. */
let at = 0;
beforeEach(() => {
  at = 0;
  vi.spyOn(performance, "now").mockImplementation(() => at);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("onboarding welcome motion length", () => {
  it("a zero motion length shows the finished welcome at once", async () => {
    const m = await mountOnboarding(
      freshRoot("[onboarding]\nintroMs = 5000\n[ui]\nmotionScale = 0\n", true),
    );
    await m.settle();
    expect(ruleCells(m.frame())).toBe(RULE_FULL);
  });

  it("a motion length of 200 plays the intro twice as long", async () => {
    const m = await mountOnboarding(
      freshRoot("[onboarding]\nintroMs = 1000\n[ui]\nmotionScale = 200\n", true),
    );
    // This terminal never answers the graphics probe: the intro starts after its 2.5 s grace.
    await new Promise((done) => setTimeout(done, 2600));
    await m.settle();
    // 300 ms in: about a third of the rule at 200, where a 1000 ms intro would have drawn it nearly whole.
    at = 300;
    await vi.waitFor(async () => {
      await m.settle();
      expect(ruleCells(m.frame())).toBeGreaterThan(0);
    });
    expect(ruleCells(m.frame())).toBeLessThan(RULE_FULL / 2);
    at = 2000;
    await vi.waitFor(async () => {
      await m.settle();
      expect(ruleCells(m.frame())).toBe(RULE_FULL);
    });
  });
});
