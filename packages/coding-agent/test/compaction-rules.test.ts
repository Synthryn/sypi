import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type CompactionRule,
  compareVersions,
  DEFAULT_CUT_FRACTION,
  EMPTY_RULES,
  parseModelVersion,
  readCompactionCut,
  readCompactionRules,
  resolveCompactionRule,
  ruleCutTokens,
  seedCompactionRules,
  validateRulesFile,
  versionInBounds,
} from "../src/core/compaction/rules.ts";

let agentDir: string;
let cwd: string;

beforeEach(() => {
  const root = mkdtempSync(join(tmpdir(), "sypi-compaction-rules-"));
  agentDir = join(root, "agent");
  cwd = join(root, "project");
  mkdirSync(agentDir, { recursive: true });
  mkdirSync(cwd, { recursive: true });
});

afterEach(() => {
  rmSync(join(agentDir, ".."), { recursive: true, force: true });
});

function writeRules(body: string): void {
  writeFileSync(join(agentDir, "compaction.json"), body);
}

function writeProfile(body: unknown): void {
  const dir = join(agentDir, "profiles");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "personal.json"), JSON.stringify(body));
}

describe("model version matching", () => {
  it("parses and compares version tuples", () => {
    expect(parseModelVersion("claude-3.5-sonnet")).toEqual([3, 5]);
    expect(parseModelVersion("no-digits")).toBeUndefined();
    expect(compareVersions([3, 5], [3, 5])).toBe(0);
    expect(compareVersions([3, 5], [3, 6])).toBe(-1);
    expect(compareVersions([4], [3, 9])).toBe(1);
  });

  it("bounds a model id inclusively at both ends", () => {
    expect(versionInBounds("claude-3.5-x", "3.0", "4.0")).toBe(true);
    expect(versionInBounds("claude-2.1-x", "3.0")).toBe(false);
    expect(versionInBounds("no-digits", "3.0")).toBe(false);
  });
});

describe("rule resolution", () => {
  it("resolves by precedence: exact, then regex, then version bounds", () => {
    const rules: CompactionRule[] = [
      { versionMin: "3.0", fraction: 0.7 },
      { regex: "claude-.*", fraction: 0.8 },
      { model: "claude-3.5-sonnet", fraction: 0.9 },
    ];
    expect(resolveCompactionRule(rules, "claude-3.5-sonnet")?.fraction).toBe(0.9);
    expect(resolveCompactionRule(rules, "claude-4-opus")?.fraction).toBe(0.8);
    expect(resolveCompactionRule(rules, "gpt-4.1")?.fraction).toBe(0.7);
    expect(resolveCompactionRule(rules, "llama")).toBeUndefined();
  });
});

describe("cut points", () => {
  it("falls back to the given fraction with no rule or no cut", () => {
    expect(ruleCutTokens(100_000, undefined, 0.8)).toBe(80_000);
    expect(ruleCutTokens(100_000, {}, 0.8)).toBe(80_000);
  });

  it("takes the earlier of two cuts by default and the later under and", () => {
    const rule: CompactionRule = { maxTokens: 150_000, fraction: 0.9 };
    expect(ruleCutTokens(1_000_000, rule, 0.8)).toBe(150_000);
    expect(ruleCutTokens(1_000_000, { ...rule, combine: "and" }, 0.8)).toBe(900_000);
  });

  it("uses the absolute count when the window is unknown", () => {
    expect(ruleCutTokens(0, { maxTokens: 150_000 }, 0.8)).toBe(150_000);
    expect(ruleCutTokens(0, { fraction: 0.9 }, 0.8)).toBeUndefined();
    expect(ruleCutTokens(0, undefined, 0.8)).toBeUndefined();
  });
});

describe("rules file", () => {
  it("seeds once without replacing an existing rule file", () => {
    expect(seedCompactionRules(agentDir)).toBe(true);
    expect(readCompactionRules(agentDir)).toEqual({ file: EMPTY_RULES, invalid: false });
    writeRules(JSON.stringify({ rules: [{ model: "kept", fraction: 0.7 }] }));
    expect(seedCompactionRules(agentDir)).toBe(false);
    expect(readCompactionRules(agentDir).file.rules).toEqual([{ model: "kept", fraction: 0.7 }]);
  });

  it("accepts a well-formed file and rejects every malformed shape", () => {
    expect(validateRulesFile({ rules: [{ model: "x", fraction: 0.9 }] })).toBeDefined();
    expect(validateRulesFile({ rules: "nope" })).toBeUndefined();
    expect(validateRulesFile({ rules: [{ fraction: "high" }] })).toBeUndefined();
    expect(validateRulesFile({ rules: [{ regex: "(" }] })).toBeUndefined();
    expect(validateRulesFile({ rules: [{ combine: "maybe" }] })).toBeUndefined();
    expect(validateRulesFile([])).toBeUndefined();
  });

  it("reads an absent file as no rules and not invalid", () => {
    expect(readCompactionRules(agentDir)).toEqual({ file: { rules: [] }, invalid: false });
  });

  it("flags a present-but-broken file without adopting it", () => {
    writeRules("{ not json");
    const read = readCompactionRules(agentDir);
    expect(read.invalid).toBe(true);
    expect(read.file.rules).toEqual([]);
  });
});

describe("the resolved cut", () => {
  it("defaults to the code fraction with no profile and no rules", () => {
    const cut = readCompactionCut(cwd, agentDir, false);
    expect(cut.enabled).toBe(true);
    expect(cut.promote).toBe(true);
    expect(cut.cutTokens(100_000, "any-model")).toBe(100_000 * DEFAULT_CUT_FRACTION);
  });

  it("honours the profile fraction, and ignores an out-of-range one", () => {
    writeProfile({ compaction: { threshold: 0.5 } });
    expect(readCompactionCut(cwd, agentDir, false).cutTokens(100_000, "m")).toBe(50_000);
    writeProfile({ compaction: { threshold: 4 } });
    expect(readCompactionCut(cwd, agentDir, false).cutTokens(100_000, "m")).toBe(80_000);
  });

  it("lets a matching rule win over the profile fraction", () => {
    writeProfile({ compaction: { threshold: 0.9 } });
    writeRules(JSON.stringify({ rules: [{ model: "claude-test", fraction: 0.5 }] }));
    const cut = readCompactionCut(cwd, agentDir, false);
    expect(cut.cutTokens(100_000, "claude-test")).toBe(50_000);
    expect(cut.cutTokens(100_000, "other")).toBe(90_000);
  });

  it("reports the profile switching auto-compaction off", () => {
    writeProfile({ compaction: { autoCompact: false } });
    expect(readCompactionCut(cwd, agentDir, false).enabled).toBe(false);
  });

  it("lets a profile disable promotion while retaining compaction", () => {
    writeProfile({ compaction: { promote: false } });
    const cut = readCompactionCut(cwd, agentDir, false);
    expect(cut.enabled).toBe(true);
    expect(cut.promote).toBe(false);
  });

  it("uses a valid profile protected-zone size", () => {
    writeProfile({ compaction: { protectedRecentTokens: 12_345 } });
    expect(readCompactionCut(cwd, agentDir, false).protectedRecentTokens).toBe(12_345);
    writeProfile({ compaction: { protectedRecentTokens: 0 } });
    expect(readCompactionCut(cwd, agentDir, false).protectedRecentTokens).toBeUndefined();
  });
});
