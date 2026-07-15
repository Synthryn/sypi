import { writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  check,
  evaluate,
  globToRegExp,
  loadRuleset,
  ruleMatches,
  rulesetPath,
  type PermissionRule,
} from "../../core/perm-client.ts";
import { createHarness } from "../harness.ts";

const RULES: PermissionRule[] = [
  { action: "deny", tool: "bash", command: "rm -rf*" },
  { action: "deny", tool: "bash", command: "git push --force*" },
  { action: "allow", tool: "bash", command: "ls*" },
  { action: "allow", tool: "read", path: "**/*.ts" },
  { action: "deny", tool: "read", path: "**/.ssh/**" },
];

describe("core/perm-client", () => {
  it("translates globs", () => {
    expect(globToRegExp("*.ts").test("a.ts")).toBe(true);
    expect(globToRegExp("*.ts").test("dir/a.ts")).toBe(false);
    expect(globToRegExp("**/*.ts").test("dir/sub/a.ts")).toBe(true);
    expect(globToRegExp("file?.md").test("file1.md")).toBe(true);
  });

  it("first matching rule wins; unmatched is ask", () => {
    expect(evaluate(RULES, { tool: "bash", command: "rm -rf /tmp/x" })).toBe("deny");
    expect(evaluate(RULES, { tool: "bash", command: "ls -la" })).toBe("allow");
    expect(evaluate(RULES, { tool: "bash", command: "git commit" })).toBe("ask");
    expect(evaluate(RULES, { tool: "read", path: "src/a.ts" })).toBe("allow");
  });

  it("command globs match prefixes so flags cannot slip past", () => {
    const rule: PermissionRule = { action: "deny", tool: "bash", command: "git push" };
    expect(ruleMatches(rule, { tool: "bash", command: "git push origin main" })).toBe(true);
    expect(ruleMatches(rule, { tool: "bash", command: "git pull" })).toBe(false);
  });

  it("loads JSONL rulesets, skipping malformed lines, and checks headless deny-by-default", () => {
    createHarness();
    // check() with no ruleset resolves to the profile fallback ruleset (`personal`).
    writeFileSync(
      rulesetPath("personal"),
      [
        JSON.stringify({ action: "allow", tool: "bash", command: "ls*" }),
        "not json at all",
        JSON.stringify({ action: "deny", tool: "bash", command: "rm*" }),
        JSON.stringify({ bogus: true }),
      ].join("\n"),
    );
    const rules = loadRuleset("personal");
    expect(rules.length).toBe(2);
    expect(check({ tool: "bash", command: "ls" })).toBe("allow");
    expect(check({ tool: "bash", command: "rm -rf /" })).toBe("deny");
    expect(check({ tool: "bash", command: "git status" })).toBe("ask");
    expect(check({ tool: "bash", command: "git status" }, { headless: true })).toBe("deny");
    expect(loadRuleset("missing")).toEqual([]);
  });
});
