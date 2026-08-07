import { mkdirSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  evaluate,
  globToRegExp,
  ruleMatches,
  type PermissionRule,
} from "../src/core/permission-rules.ts";
import {
  PermissionRulesetError,
  PermissionRulesetStore,
} from "../src/core/permission-ruleset-store.ts";
import { createHarness } from "../../../test/harness.ts";

const RULES: PermissionRule[] = [
  { action: "deny", tool: "bash", command: "rm -rf*" },
  { action: "deny", tool: "bash", command: "git push --force*" },
  { action: "allow", tool: "bash", command: "ls*" },
  { action: "allow", tool: "read", path: "**/*.ts" },
  { action: "deny", tool: "read", path: "**/.ssh/**" },
];

/** The product ruleset store over the harness agent dir, real filesystem seams. */
function store(): PermissionRulesetStore {
  return new PermissionRulesetStore();
}

describe("core/perm-client rules", () => {
  it("translates globs", () => {
    expect(globToRegExp("*.ts").test("a.ts")).toBe(true);
    expect(globToRegExp("*.ts").test("dir/a.ts")).toBe(false);
    expect(globToRegExp("**/*.ts").test("dir/sub/a.ts")).toBe(true);
    expect(globToRegExp("file?.md").test("file1.md")).toBe(true);
  });

  it("rejects ruleset names that could escape product state", () => {
    createHarness();
    for (const name of ["../outside", "nested/rules", "nested\\rules", "/outside", ""]) {
      expect(() => store().path(name)).toThrow(/invalid permission ruleset name/);
    }
  });

  it("does not offer malformed ruleset filenames to an interactive picker", () => {
    createHarness();
    const s = store();
    mkdirSync(dirname(s.path("personal")), { recursive: true });
    writeFileSync(s.path("personal"), "");
    writeFileSync(join(dirname(s.path("personal")), "bad name.jsonl"), "");
    expect(s.list()).toEqual(["personal"]);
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

  it("loads valid JSONL rulesets and evaluates deny-by-default for unmatched asks", () => {
    createHarness();
    const s = store();
    // No profile fallback facade: the caller loads the named ruleset directly.
    mkdirSync(dirname(s.path("personal")), { recursive: true });
    writeFileSync(
      s.path("personal"),
      [
        JSON.stringify({ action: "allow", tool: "bash", command: "ls*" }),
        JSON.stringify({ action: "deny", tool: "bash", command: "rm*" }),
      ].join("\n"),
    );
    const rules = s.load("personal");
    expect(rules.length).toBe(2);
    expect(evaluate(rules, { tool: "bash", command: "ls" })).toBe("allow");
    expect(evaluate(rules, { tool: "bash", command: "rm -rf /" })).toBe("deny");
    expect(evaluate(rules, { tool: "bash", command: "git status" })).toBe("ask");
    expect(s.load("missing")).toEqual([]);
  });

  it.each([
    ["tool", { action: "allow", tool: 1 }],
    ["command", { action: "allow", command: 1 }],
    ["path", { action: "allow", path: 1 }],
    ["unknown field", { action: "allow", glob: "*" }],
  ])("fails closed when a rule has an invalid %s", (_label, invalid) => {
    createHarness();
    const s = store();
    mkdirSync(dirname(s.path("personal")), { recursive: true });
    writeFileSync(
      s.path("personal"),
      `${JSON.stringify({ action: "allow" })}\n${JSON.stringify(invalid)}\n`,
    );

    expect(() => s.load("personal")).toThrow(PermissionRulesetError);
    expect(() => s.load("personal")).toThrow(/line 2 is invalid/);
  });

  it("reports malformed JSON with its ruleset path and line", () => {
    createHarness();
    const s = store();
    const path = s.path("personal");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify({ action: "deny" })}\n{bad\n`);

    expect(() => s.load("personal")).toThrow(
      `permission ruleset "${path}" line 2 is invalid: expected valid JSON - fix or remove the line`,
    );
  });
});

describe("core/perm-client mtime-cache", () => {
  it("re-reads a rewritten ruleset whose mtime and size are restored", () => {
    createHarness();
    const s = store();
    const path = s.path("personal");
    mkdirSync(dirname(path), { recursive: true });
    // `aaa` and `bbb` are equal byte length, so only the timestamps could tell
    // the rewrite apart — and the file is young enough that they cannot.
    const a = JSON.stringify({ action: "allow", tool: "aaa" });
    const b = JSON.stringify({ action: "allow", tool: "bbb" });
    // A fixed, ms-precision mtime so the frozen key reproduces exactly (APFS keeps
    // sub-ms mtimes, which utimesSync from a Date would otherwise round away).
    const frozen = new Date(1_700_000_000_000);
    writeFileSync(path, `${a}\n`);
    utimesSync(path, frozen, frozen);
    expect(s.load("personal")[0]?.tool).toBe("aaa"); // reads + caches at `frozen`
    expect(s.load("personal")[0]?.tool).toBe("aaa");

    writeFileSync(path, `${b}\n`);
    utimesSync(path, frozen, frozen);
    expect(s.load("personal")[0]?.tool).toBe("bbb");

    // A genuine mtime bump is picked up too.
    const later = new Date(frozen.getTime() + 2000);
    utimesSync(path, later, later);
    expect(s.load("personal")[0]?.tool).toBe("bbb");
  });

  it("never serves a cache entry read inside its file's timestamp granule", () => {
    // A frozen clock stands in for a filesystem whose stamps are too coarse to
    // record the rewrite: identical mtime and ctime on either side of it. A
    // cache keyed on the stamps alone hands back the withdrawn rule.
    vi.useFakeTimers();
    try {
      let raw = `${JSON.stringify({ action: "allow", tool: "aaa" })}\n`;
      const stamp = Date.now();
      const s = new PermissionRulesetStore({
        directory: () => "/state/permissions",
        readText: () => raw,
        mtimeMs: () => stamp,
      });

      expect(s.load("personal")[0]?.tool).toBe("aaa");
      raw = `${JSON.stringify({ action: "allow", tool: "bbb" })}\n`;
      expect(s.load("personal")[0]?.tool).toBe("bbb");
    } finally {
      vi.useRealTimers();
    }
  });

  it("serves a settled ruleset from cache without re-reading it", () => {
    // The mirror image: stamps older than any write granule are a sound key, so
    // the hot authorization path keeps its cache.
    let reads = 0;
    const s = new PermissionRulesetStore({
      directory: () => "/state/permissions",
      readText: () => {
        reads += 1;
        return `${JSON.stringify({ action: "allow", tool: "aaa" })}\n`;
      },
      mtimeMs: () => 1,
    });

    expect(s.load("personal")[0]?.tool).toBe("aaa");
    expect(s.load("personal")[0]?.tool).toBe("aaa");
    expect(reads).toBe(1);
  });

  it("missing rulesets yield []; corrupt rulesets fail closed and heal on edit", () => {
    createHarness();
    const s = store();
    expect(s.load("ghost")).toEqual([]); // missing → []
    const path = s.path("broken");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "not json\n{bad");
    expect(() => s.load("broken")).toThrow(PermissionRulesetError);
    const later = new Date(statSync(path).mtime.getTime() + 2000);
    writeFileSync(path, `${JSON.stringify({ action: "deny", tool: "x" })}\n`);
    utimesSync(path, later, later);
    expect(s.load("broken")[0]?.action).toBe("deny"); // fix picked up on mtime change
  });

  it("fails closed when an existing ruleset cannot be read", () => {
    createHarness();
    const s = store();
    const path = s.path("unavailable");
    mkdirSync(dirname(path), { recursive: true });
    mkdirSync(path);

    expect(() => s.load("unavailable")).toThrow(PermissionRulesetError);
  });

  it("writeRuleset invalidates the cache so the next load reflects the write", () => {
    createHarness();
    const s = store();
    s.write("personal", [{ action: "allow", tool: "old" }]);
    expect(s.load("personal")[0]?.tool).toBe("old"); // caches
    // A rewrite must be reflected even if it lands in the same millisecond: the
    // cache entry is dropped on write, so mtime resolution can't serve a stale hit.
    s.write("personal", [{ action: "deny", tool: "new" }]);
    expect(s.load("personal")[0]?.tool).toBe("new");
    expect(s.load("personal")[0]?.action).toBe("deny");
  });

  it("append invalidates the cache before the next authorization read", () => {
    createHarness();
    const s = store();
    s.write("personal", []);
    expect(s.load("personal")).toEqual([]); // caches the empty ruleset

    s.append("personal", { action: "deny", tool: "bash", command: "git push*" });

    expect(evaluate(s.load("personal"), { tool: "bash", command: "git push origin main" })).toBe(
      "deny",
    );
  });

  it("lists written rulesets sorted by name", () => {
    createHarness();
    const s = store();
    mkdirSync(dirname(s.path("work")), { recursive: true });
    s.write("work", [{ action: "allow", tool: "read", path: "**/*.ts" }]);
    s.write("personal", []);
    expect(s.list()).toEqual(["personal", "work"]);
  });
});
