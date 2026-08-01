import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appendRulesetRule,
  check,
  evaluate,
  globToRegExp,
  listRulesets,
  loadRuleset,
  PermissionRulesetError,
  resetRulesetCache,
  ruleMatches,
  rulesetPath,
  writeRuleset,
  type PermissionRule,
} from "../../../core/perm-client.ts";
import { createHarness } from "../../../test/harness.ts";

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

  it("rejects ruleset names that could escape product state", () => {
    createHarness();
    for (const name of ["../outside", "nested/rules", "nested\\rules", "/outside", ""]) {
      expect(() => rulesetPath(name)).toThrow(/invalid permission ruleset name/);
    }
  });

  it("does not offer malformed ruleset filenames to an interactive picker", () => {
    createHarness();
    writeFileSync(rulesetPath("personal"), "");
    writeFileSync(join(dirname(rulesetPath("personal")), "bad name.jsonl"), "");
    expect(listRulesets()).toEqual(["personal"]);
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

  it("loads valid JSONL rulesets and checks headless deny-by-default", () => {
    createHarness();
    // check() with no ruleset resolves to the profile fallback ruleset (`personal`).
    writeFileSync(
      rulesetPath("personal"),
      [
        JSON.stringify({ action: "allow", tool: "bash", command: "ls*" }),
        JSON.stringify({ action: "deny", tool: "bash", command: "rm*" }),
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

  it.each([
    ["tool", { action: "allow", tool: 1 }],
    ["command", { action: "allow", command: 1 }],
    ["path", { action: "allow", path: 1 }],
    ["unknown field", { action: "allow", glob: "*" }],
  ])("fails closed when a rule has an invalid %s", (_label, invalid) => {
    createHarness();
    writeFileSync(
      rulesetPath("personal"),
      `${JSON.stringify({ action: "allow" })}\n${JSON.stringify(invalid)}\n`,
    );

    expect(() => loadRuleset("personal")).toThrow(PermissionRulesetError);
    expect(() => check({ tool: "bash", command: "anything" })).toThrow(/line 2 is invalid/);
  });

  it("reports malformed JSON with its ruleset path and line", () => {
    createHarness();
    const path = rulesetPath("personal");
    writeFileSync(path, `${JSON.stringify({ action: "deny" })}\n{bad\n`);

    expect(() => loadRuleset("personal")).toThrow(
      `permission ruleset "${path}" line 2 is invalid: expected valid JSON - fix or remove the line`,
    );
  });
});

describe("core/perm-client mtime-cache", () => {
  afterEach(() => {
    resetRulesetCache();
  });

  it("serves an unchanged ruleset from cache but re-reads when its file identity changes", () => {
    createHarness();
    resetRulesetCache();
    const path = rulesetPath("personal");
    // `aaa` and `bbb` are equal byte length. Restoring mtime after the swap
    // must still invalidate: ctime identifies the rewrite.
    const a = JSON.stringify({ action: "allow", tool: "aaa" });
    const b = JSON.stringify({ action: "allow", tool: "bbb" });
    // A fixed, ms-precision mtime so the frozen key reproduces exactly (APFS keeps
    // sub-ms mtimes, which utimesSync from a Date would otherwise round away).
    const frozen = new Date(1_700_000_000_000);
    writeFileSync(path, `${a}\n`);
    utimesSync(path, frozen, frozen);
    expect(loadRuleset("personal")[0]?.tool).toBe("aaa"); // reads + caches at `frozen`
    expect(loadRuleset("personal")[0]?.tool).toBe("aaa"); // unchanged cache hit

    // Content changes but mtime and size are restored. ctime changes with the
    // write, so the authorization path re-reads instead of retaining stale policy.
    writeFileSync(path, `${b}\n`);
    utimesSync(path, frozen, frozen);
    expect(loadRuleset("personal")[0]?.tool).toBe("bbb");

    // A genuine mtime bump is picked up too.
    const later = new Date(frozen.getTime() + 2000);
    utimesSync(path, later, later);
    expect(loadRuleset("personal")[0]?.tool).toBe("bbb");
  });

  it("missing rulesets yield []; corrupt rulesets fail closed and heal on edit", () => {
    createHarness();
    resetRulesetCache();
    expect(loadRuleset("ghost")).toEqual([]); // missing → []
    const path = rulesetPath("broken");
    writeFileSync(path, "not json\n{bad");
    expect(() => loadRuleset("broken")).toThrow(PermissionRulesetError);
    const later = new Date(statSync(path).mtime.getTime() + 2000);
    writeFileSync(path, `${JSON.stringify({ action: "deny", tool: "x" })}\n`);
    utimesSync(path, later, later);
    expect(loadRuleset("broken")[0]?.action).toBe("deny"); // fix picked up on mtime change
  });

  it("fails closed when an existing ruleset cannot be read", () => {
    createHarness();
    resetRulesetCache();
    const path = rulesetPath("unavailable");
    mkdirSync(path);

    expect(() => loadRuleset("unavailable")).toThrow(PermissionRulesetError);
  });

  it("writeRuleset invalidates the cache so the next load reflects the write", () => {
    createHarness();
    resetRulesetCache();
    writeRuleset("personal", [{ action: "allow", tool: "old" }]);
    expect(loadRuleset("personal")[0]?.tool).toBe("old"); // caches
    // A rewrite must be reflected even if it lands in the same millisecond: the
    // cache entry is dropped on write, so mtime resolution can't serve a stale hit.
    writeRuleset("personal", [{ action: "deny", tool: "new" }]);
    expect(loadRuleset("personal")[0]?.tool).toBe("new");
    expect(loadRuleset("personal")[0]?.action).toBe("deny");
  });

  it("appendRulesetRule invalidates the cache before the next authorization check", () => {
    createHarness();
    resetRulesetCache();
    writeRuleset("personal", []);
    expect(loadRuleset("personal")).toEqual([]); // caches the empty ruleset

    appendRulesetRule("personal", { action: "deny", tool: "bash", command: "git push*" });

    expect(check({ tool: "bash", command: "git push origin main" })).toBe("deny");
  });
});
