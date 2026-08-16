/**
 * The one signature moment: elaborate when it is allowed to be, and identical
 * to its own last frame when it is not.
 */
import { describe, expect, it } from "vitest";
import type { Fg } from "../../../coding-agent/src/core/card.ts";
import { visibleWidth } from "../../../coding-agent/src/core/tui/width.ts";
import { Intro } from "../../../coding-agent/src/core/tui/intro.ts";
import { ONBOARDING_MOTION } from "../../../coding-agent/src/core/tui/motion.ts";

const fg: Fg = (_role, text) => text;

function intro(level: "full" | "reduced" | "none", clock: { now: number }): Intro {
  return new Intro({ level, foreground: fg, now: () => clock.now });
}

describe("Intro", () => {
  it("assembles the wordmark a character at a time", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    const first = reveal.render(60)[0] ?? "";
    clock.now = ONBOARDING_MOTION.periodMs * 4;
    const middle = reveal.render(60)[0] ?? "";
    clock.now = 10_000;
    const last = reveal.render(60)[0] ?? "";
    expect(first.trim()).toBe("s");
    expect(middle.trim().length).toBeGreaterThan(first.trim().length);
    expect(middle).not.toBe(last);
    expect(last.trim().toLowerCase()).toBe(ONBOARDING_MOTION.still);
  });

  it("grows its rule as the wordmark arrives", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = ONBOARDING_MOTION.periodMs * 4;
    const early = reveal.render(60)[1] ?? "";
    clock.now = 10_000;
    const settled = reveal.render(60)[1] ?? "";
    expect(early.trim().length).toBeLessThan(settled.trim().length);
    expect(settled.trim().length).toBe(ONBOARDING_MOTION.still.length);
  });

  it("keeps the intro to its compact signature on wide and narrow terminals", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    const first = reveal.render(60);
    clock.now = ONBOARDING_MOTION.periodMs * 2;
    const next = reveal.render(60);

    expect(first).toHaveLength(2);
    expect(next).toHaveLength(2);
    expect(first.join("\n")).not.toBe(next.join("\n"));
    expect(reveal.render(20)).toHaveLength(2);
  });

  it("settles the wordmark after its finite reveal", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = ONBOARDING_MOTION.durationMs === "sustained" ? 0 : ONBOARDING_MOTION.durationMs;
    const afterReveal = reveal.render(60);
    clock.now += ONBOARDING_MOTION.periodMs;
    const next = reveal.render(60);

    expect(afterReveal).toEqual(next);
    expect(reveal.periodMs).toBe(0);
  });

  it("holds the settled wordmark still in a narrow terminal", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = 2_000;
    const first = reveal.render(20)[0] ?? "";
    clock.now += ONBOARDING_MOTION.periodMs;
    const next = reveal.render(20)[0] ?? "";

    expect(first).toBe(next);
    expect(first.toLowerCase().trim()).toBe(ONBOARDING_MOTION.still);
    expect(next.toLowerCase().trim()).toBe(ONBOARDING_MOTION.still);
  });

  it("shows the settled frame immediately when motion is reduced or off", () => {
    const clock = { now: 0 };
    for (const level of ["reduced", "none"] as const) {
      const reveal = intro(level, clock);
      reveal.start();
      expect(reveal.done, level).toBe(true);
      expect((reveal.render(60)[0] ?? "").trim(), level).toBe(ONBOARDING_MOTION.still);
      expect(reveal.periodMs, level).toBe(0);
    }
  });

  it("schedules nothing once settled and lands on the final frame", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    expect(reveal.periodMs).toBe(ONBOARDING_MOTION.periodMs);
    reveal.settle();
    expect(reveal.done).toBe(true);
    expect(reveal.periodMs).toBe(0);
    expect((reveal.render(60)[0] ?? "").trim()).toBe(ONBOARDING_MOTION.still);
  });

  it("finishes within its declared run time", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = ONBOARDING_MOTION.durationMs === "sustained" ? 0 : ONBOARDING_MOTION.durationMs;
    expect(reveal.done).toBe(true);
    expect(ONBOARDING_MOTION.durationMs).toBe(800);
  });

  it("keeps the settled intro within a narrow terminal", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    reveal.start();
    clock.now = 10_000;
    const narrow = reveal.render(20);
    expect(narrow).toHaveLength(2);
    for (const line of narrow) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
  });

  it("holds still until it is started", () => {
    const clock = { now: 0 };
    const reveal = intro("full", clock);
    expect(reveal.done).toBe(true);
    expect(reveal.stateKey()).toBe("9:0");
  });
});
