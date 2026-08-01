/**
 * The plan subsystem with no extension in sight: the step model, the approval
 * pipeline that writes tasks, and the profile-tunable planning threshold.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { profilePath, resetProfileWatch, setActiveProfile } from "../../core/profile.ts";
import {
  approvePlan,
  DEFAULT_MIN_STEPS,
  normalizeSteps,
  planMinSteps,
  renderPlan,
} from "../../core/plan.ts";
import { resolveTaskTarget } from "../../core/taskstore.ts";
import { createHarness, type Harness } from "../harness.ts";

/** Task files (`<prefix>-<n>.md`) currently in the store for `cwd`, sorted. */
function taskFiles(cwd: string): string[] {
  const { dir } = resolveTaskTarget(cwd);
  try {
    return readdirSync(dir)
      .filter((name) => /^[A-Za-z][A-Za-z0-9]*-\d+\.md$/.test(name))
      .toSorted();
  } catch {
    return [];
  }
}

function readTaskFile(cwd: string, name: string): string {
  return readFileSync(join(resolveTaskTarget(cwd).dir, name), "utf8");
}

describe("the plan model", () => {
  it("renders a plan as a numbered ASCII list", () => {
    expect(renderPlan({ steps: ["first", "second"], approved: false })).toBe("1. first\n2. second");
    expect(renderPlan({ title: "ship v1", steps: ["a"], approved: false })).toBe(
      "Plan: ship v1\n1. a",
    );
  });

  it("annotates an approved plan with the ids it produced", () => {
    expect(renderPlan({ steps: ["a"], approved: true, taskIds: ["T-001"] })).toContain(
      "approved -> T-001",
    );
  });

  it("normalizeSteps trims and drops blank steps", () => {
    expect(normalizeSteps([" a ", "", "  ", "b"])).toEqual(["a", "b"]);
  });

  it("normalizeSteps collapses embedded newlines/whitespace to one line", () => {
    // A model-drafted multi-line step must not survive as a bare frontmatter line.
    expect(normalizeSteps(["Refactor parser\nand add tests"])).toEqual([
      "Refactor parser and add tests",
    ]);
    expect(normalizeSteps(["a\t \n b"])).toEqual(["a b"]);
  });
});

describe("approving a plan", () => {
  let h: Harness;

  beforeEach(() => {
    resetProfileWatch();
    h = createHarness();
  });

  it("writes one task per step and records the ids on the plan", () => {
    const plan = { steps: ["build the parser", "wire the CLI"], approved: false };
    const ids = approvePlan(plan, h.cwd);

    expect(ids).toEqual(["T-001", "T-002"]);
    expect(plan).toMatchObject({ approved: true, taskIds: ids });
    expect(taskFiles(h.cwd)).toEqual(["T-001.md", "T-002.md"]);
    expect(readTaskFile(h.cwd, "T-001.md")).toContain("title: build the parser");
    expect(readTaskFile(h.cwd, "T-002.md")).toContain("title: wire the CLI");
  });

  it("is idempotent — re-approving returns the first ids and writes nothing more", () => {
    const plan = { steps: ["only"], approved: false };
    const first = approvePlan(plan, h.cwd);
    expect(approvePlan(plan, h.cwd)).toEqual(first);
    expect(taskFiles(h.cwd)).toEqual(["T-001.md"]);
  });

  it("writes the on-disk task-file shape the task store reads back", () => {
    approvePlan({ steps: ["build the parser"], approved: false }, h.cwd);
    const first = readTaskFile(h.cwd, "T-001.md");
    expect(first.startsWith("---\n")).toBe(true);
    for (const field of [
      "id: T-001",
      "status: todo",
      "assignee: null",
      "priority: null",
      "tags: []",
      "depends_on: []",
      "## Goal",
      "## Acceptance Criteria",
      "- [ ]",
      "## Progress",
    ]) {
      expect(first).toContain(field);
    }
  });

  it("quotes a step title that would otherwise break the frontmatter", () => {
    approvePlan({ steps: ["fix: the thing"], approved: false }, h.cwd);
    expect(readTaskFile(h.cwd, "T-001.md")).toContain('title: "fix: the thing"');
  });
});

describe("the planning threshold", () => {
  let h: Harness;

  beforeEach(() => {
    resetProfileWatch();
    h = createHarness();
  });

  it("defaults when the profile carries no plan.minSteps", () => {
    expect(planMinSteps(h.cwd)).toBe(DEFAULT_MIN_STEPS);
  });

  it("honors a profile's plan.minSteps override", () => {
    // The `plan` key is not in core's profile schema yet (tolerated, read
    // defensively) — write the profile file directly and activate it.
    writeFileSync(profilePath("planner"), `${JSON.stringify({ plan: { minSteps: 5 } })}\n`);
    setActiveProfile("planner");
    expect(planMinSteps(h.cwd)).toBe(5);
  });

  it("ignores a nonsense override rather than planning at zero steps", () => {
    writeFileSync(profilePath("bad"), `${JSON.stringify({ plan: { minSteps: "lots" } })}\n`);
    setActiveProfile("bad");
    expect(planMinSteps(h.cwd)).toBe(DEFAULT_MIN_STEPS);
  });

  it("uses trusted project fields without changing the global profile bytes", () => {
    writeFileSync(profilePath("planner"), `${JSON.stringify({ plan: { minSteps: 5 } })}\n`);
    setActiveProfile("planner");
    mkdirSync(join(h.cwd, ".sypi"));
    writeFileSync(join(h.cwd, ".sypi", "profile.json"), '{"plan":{"minSteps":7}}\n');
    const globalBytes = readFileSync(profilePath("planner"), "utf8");

    expect(planMinSteps(h.cwd, true)).toBe(7);
    expect(readFileSync(profilePath("planner"), "utf8")).toBe(globalBytes);
  });

  it("does not read an untrusted project profile", () => {
    writeFileSync(profilePath("planner"), `${JSON.stringify({ plan: { minSteps: 5 } })}\n`);
    setActiveProfile("planner");
    mkdirSync(join(h.cwd, ".sypi"));
    writeFileSync(join(h.cwd, ".sypi", "profile.json"), '{"plan":{"minSteps":7}}\n');

    expect(planMinSteps(h.cwd, false)).toBe(5);
  });

  it("falls back to global fields when a trusted project profile is malformed", () => {
    writeFileSync(profilePath("planner"), `${JSON.stringify({ plan: { minSteps: 5 } })}\n`);
    setActiveProfile("planner");
    mkdirSync(join(h.cwd, ".sypi"));
    writeFileSync(join(h.cwd, ".sypi", "profile.json"), "not json\n");

    expect(planMinSteps(h.cwd, true)).toBe(5);
  });
});
