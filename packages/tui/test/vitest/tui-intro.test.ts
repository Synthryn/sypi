/**
 * The one signature moment: elaborate when it is allowed to be, and identical
 * to its own last frame when it is not.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../../core/card.ts";
import { Intro, INTRO_FRAMES, TAGLINE_MIN_COLUMNS } from "../../../../core/tui/intro.ts";
import { INTRO_MOTION } from "../../../../core/tui/motion.ts";
import { visibleWidth } from "../../../../core/width.ts";

const fg: Fg = (_role, text) => text;

function intro(level: "full" | "reduced" | "none", clock: { now: number }): Intro {
  return new Intro(
    { wordmark: "aurora", tagline: "one line under the rule", fg, level },
    () => clock.now,
  );
}

describe("Intro", () => {
  it("assembles the wordmark a character at a time", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    const first = reveal.builder()(60)[0] ?? "";
    clock.now = INTRO_MOTION.periodMs * 4;
    const middle = reveal.builder()(60)[0] ?? "";
    clock.now = 10_000;
    const last = reveal.builder()(60)[0] ?? "";
    expect(first.trim()).toBe("a");
    expect(middle.trim().length).toBeGreaterThan(first.trim().length);
    expect(middle).not.toBe(last);
    expect(last.trim()).toBe("aurora");
  });

  it("draws its rule outward from the centre", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = INTRO_MOTION.periodMs * 4;
    const early = reveal.builder()(60)[1] ?? "";
    clock.now = 10_000;
    const settled = reveal.builder()(60)[1] ?? "";
    expect(early.startsWith(" ")).toBe(true);
    expect(early.trim().length).toBeLessThan(settled.trim().length);
    expect(settled.trim().length).toBe("aurora".length);
  });

  it("shows the settled frame immediately when motion is reduced or off", () => {
    const clock = { now: 0 };
    for (const level of ["reduced", "none"] as const) {
      const reveal = intro(level, clock);
      reveal.start();
      expect(reveal.done, level).toBe(true);
      expect((reveal.builder()(60)[0] ?? "").trim(), level).toBe("aurora");
      expect(reveal.periodMs, level).toBe(0);
    }
  });

  it("schedules nothing once skipped, and lands on the settled frame", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    expect(reveal.periodMs).toBe(INTRO_MOTION.periodMs);
    reveal.skip();
    expect(reveal.done).toBe(true);
    expect(reveal.periodMs).toBe(0);
    expect((reveal.builder()(60)[0] ?? "").trim()).toBe("aurora");
  });

  it("finishes within its declared run time", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = INTRO_MOTION.durationMs === "sustained" ? 0 : INTRO_MOTION.durationMs;
    expect(reveal.done).toBe(true);
    expect(INTRO_FRAMES * INTRO_MOTION.periodMs).toBe(INTRO_MOTION.durationMs);
  });

  it("drops the tagline before the wordmark on a narrow terminal", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = 10_000;
    const wide = reveal.builder()(TAGLINE_MIN_COLUMNS);
    const narrow = reveal.builder()(20);
    expect(wide).toHaveLength(3);
    expect(narrow).toHaveLength(2);
    for (const line of narrow) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
  });

  it("holds still until it is started", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    expect(reveal.done).toBe(true);
    expect(reveal.stateHash()).toBe(String(INTRO_FRAMES - 1));
  });
});
