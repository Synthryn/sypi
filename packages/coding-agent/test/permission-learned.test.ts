import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import {
  clearLearned,
  LearnedStoreError,
  learnedStorePath,
  loadLearnedDenies,
  recordDenial,
} from "../src/core/permission-learned.ts";

describe("learned permission denials", () => {
  const root = mkdtempSync(join(tmpdir(), "sypi-learned-"));
  mkdirSync(join(root, "permissions"));

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    mkdirSync(join(root, "permissions"), { recursive: true });
  });

  it("compiles repeated denials into a deny-only rule", () => {
    const query = { tool: "bash", command: "git push" };
    expect(recordDenial("personal", query, root).learned).toBe(false);
    expect(recordDenial("personal", query, root).learned).toBe(true);
    expect(loadLearnedDenies("personal", root)).toEqual([
      { action: "deny", tool: "bash", command: "git push" },
    ]);
  });

  it("fails closed on malformed state and permits explicit recovery", () => {
    writeFileSync(learnedStorePath("personal", root), "not json");
    expect(() => loadLearnedDenies("personal", root)).toThrow(LearnedStoreError);
    expect(clearLearned("personal", root)).toBe(0);
    expect(loadLearnedDenies("personal", root)).toEqual([]);
  });

  it("rejects a ruleset path escape", () => {
    expect(() => learnedStorePath("../outside", root)).toThrow("invalid permission ruleset name");
  });

  it("keeps learned denials in the same profile namespace as rulesets", () => {
    const profile = { agentDir: root, profile: "work" };
    const query = { tool: "bash", command: "git push" };

    expect(recordDenial("strict", query, { profile }).learned).toBe(false);
    expect(recordDenial("strict", query, { profile }).learned).toBe(true);
    expect(learnedStorePath("strict", { profile })).toBe(
      join(root, "profiles", "work", "permissions", "strict.learned.json"),
    );
    expect(loadLearnedDenies("strict", { profile })).toEqual([
      { action: "deny", tool: "bash", command: "git push" },
    ]);
  });
});
