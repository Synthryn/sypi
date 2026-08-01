/**
 * The two standing style rules: both on unless a profile says otherwise, each
 * switchable without touching the other, and a switched-off rule leaves no
 * text behind rather than being negated in prose.
 */
import { describe, expect, it } from "vitest";
import { writeProfile } from "../../../core/profile.ts";
import {
  MINIMAL_SOLUTION_RULE,
  styleBlockFor,
  styleBlocks,
  styleRulesFor,
  TERSE_OUTPUT_RULE,
} from "../../../core/style.ts";
import { createHarness } from "../../../test/harness.ts";

describe("core/style", () => {
  it("defaults both rules on — no profile, empty profile, empty block", () => {
    createHarness();
    expect(styleRulesFor(undefined)).toEqual({ terseOutput: true, minimalSolution: true });
    expect(styleRulesFor({ name: "personal" })).toEqual({
      terseOutput: true,
      minimalSolution: true,
    });
    expect(styleRulesFor({ name: "personal", style: {} })).toEqual({
      terseOutput: true,
      minimalSolution: true,
    });
  });

  it("switches each rule off independently", () => {
    expect(styleRulesFor({ name: "p", style: { terseOutput: false } })).toEqual({
      terseOutput: false,
      minimalSolution: true,
    });
    expect(styleRulesFor({ name: "p", style: { minimalSolution: false } })).toEqual({
      terseOutput: true,
      minimalSolution: false,
    });
  });

  it("only an explicit false switches a rule off", () => {
    expect(styleRulesFor({ name: "p", style: { terseOutput: true } }).terseOutput).toBe(true);
    // A mistyped value is not a switch-off: the rule stays on rather than a
    // typo silently stripping the prompt.
    const mistyped = { name: "p", style: { terseOutput: "no" } } as unknown as Parameters<
      typeof styleRulesFor
    >[0];
    expect(styleRulesFor(mistyped).terseOutput).toBe(true);
  });

  it("drops a switched-off rule's text entirely, keeping the other intact", () => {
    expect(styleBlocks({ terseOutput: true, minimalSolution: true })).toEqual([
      TERSE_OUTPUT_RULE,
      MINIMAL_SOLUTION_RULE,
    ]);
    expect(styleBlocks({ terseOutput: false, minimalSolution: true })).toEqual([
      MINIMAL_SOLUTION_RULE,
    ]);
    expect(styleBlocks({ terseOutput: true, minimalSolution: false })).toEqual([TERSE_OUTPUT_RULE]);
    expect(styleBlocks({ terseOutput: false, minimalSolution: false })).toEqual([]);
  });

  it("assembles the profile's block, empty when both rules are off", () => {
    createHarness();
    writeProfile({ name: "plain", style: { terseOutput: false, minimalSolution: false } });
    expect(styleBlockFor({ name: "p" })).toContain(TERSE_OUTPUT_RULE);
    expect(
      styleBlockFor({ name: "p", style: { terseOutput: false, minimalSolution: false } }),
    ).toBe("");
  });

  it("states each rule once, as a standalone block", () => {
    const both = styleBlockFor({ name: "p" });
    expect(both.split(TERSE_OUTPUT_RULE)).toHaveLength(2);
    expect(both.split(MINIMAL_SOLUTION_RULE)).toHaveLength(2);
    // Neither block negates or references the other, so dropping one is clean.
    expect(TERSE_OUTPUT_RULE).not.toContain("Solution scope");
    expect(MINIMAL_SOLUTION_RULE).not.toContain("Output style");
  });
});
