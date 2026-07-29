import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { resetStateCache } from "../../core/state.ts";
import { createHarness, type Harness } from "../../test/harness.ts";
import {
  buildReviewPrompt,
  DEFAULT_CADENCE_CRON,
  hasReviewSchedule,
  reviewCadenceCron,
  UPSTREAM_REVIEW_MARKER,
  upstreamWatchRoot,
  weeklyReviewSeed,
} from "./schedule.ts";
import { writeUpstreamState } from "./state.ts";

let h: Harness;

beforeEach(() => {
  resetStateCache();
  h = createHarness(); // fresh temp PI_CODING_AGENT_DIR, never real user state
});

function fakeCheckout(): string {
  mkdirSync(join(h.cwd, "tooling", "upstream"), { recursive: true });
  writeFileSync(join(h.cwd, "tooling", "upstream", "cli.ts"), "");
  return h.cwd;
}

describe("upstreamWatchRoot", () => {
  it("is undefined outside the fork checkout", () => {
    expect(upstreamWatchRoot(h.cwd)).toBeUndefined();
  });

  it("returns the cwd when the review cli is present", () => {
    expect(upstreamWatchRoot(fakeCheckout())).toBe(h.cwd);
  });
});

describe("reviewCadenceCron", () => {
  it("defaults before any review has recorded a cadence", () => {
    expect(reviewCadenceCron()).toBe(DEFAULT_CADENCE_CRON);
  });

  it("reads the singleton's cadence once recorded", () => {
    writeUpstreamState({
      lastReviewedVersion: "0.82.1",
      lastReviewedAt: "2026-07-28T09:00:00Z",
      sourceRepo: "example/upstream",
      cadenceCron: "0 8 * * 2",
    });
    expect(reviewCadenceCron()).toBe("0 8 * * 2");
  });

  it("falls back on a blank recorded cadence", () => {
    writeUpstreamState({
      lastReviewedVersion: "0.82.1",
      lastReviewedAt: "2026-07-28T09:00:00Z",
      sourceRepo: "example/upstream",
      cadenceCron: "   ",
    });
    expect(reviewCadenceCron()).toBe(DEFAULT_CADENCE_CRON);
  });
});

describe("review seed", () => {
  it("builds a cron seed whose prompt opens with the marker and embeds the root", () => {
    const seed = weeklyReviewSeed("/somewhere/checkout");
    expect(seed.kind).toBe("cron");
    expect(seed.expr).toBe(DEFAULT_CADENCE_CRON);
    expect(seed.prompt.startsWith(UPSTREAM_REVIEW_MARKER)).toBe(true);
    expect(seed.prompt).toContain("/somewhere/checkout");
  });

  it("drives the whole cli flow and keeps rationale mandatory in the wording", () => {
    const prompt = buildReviewPrompt("/checkout");
    for (const step of ["fetch", "record", "pending", "mark-reviewed", "--rationale"]) {
      expect(prompt).toContain(step);
    }
    expect(prompt).toContain("upstream-adopt");
    expect(prompt).toMatch(/decline or defer takes a rationale/);
    // The slug is re-derived at run time; the prompt must never carry one.
    expect(prompt).not.toMatch(/github\.com/);
  });

  it("hasReviewSchedule matches only marker-prefixed prompts", () => {
    expect(hasReviewSchedule([])).toBe(false);
    expect(hasReviewSchedule(["water the plants"])).toBe(false);
    expect(hasReviewSchedule([`${UPSTREAM_REVIEW_MARKER}\nedited by hand`])).toBe(true);
  });
});
