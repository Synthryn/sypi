import { describe, expect, it } from "vitest";
import { DEFAULTS } from "../src/config.ts";
import { arrange, parseFindings, prompt } from "../src/findings.ts";

const files = new Set(["src/a.ts"]);
const item = (over: Record<string, unknown> = {}) => ({
  severity: "high",
  category: "bugs",
  file: "src/a.ts",
  line: 3,
  title: "Division by zero",
  explanation: "x / 0 is always Infinity.",
  ...over,
});
const parse = (reply: unknown, config = DEFAULTS) =>
  parseFindings(typeof reply === "string" ? reply : JSON.stringify(reply), files, config);

describe("parseFindings", () => {
  it("reads a bare list, a fenced list and a list after a disclosure header", () => {
    const list = [item()];
    expect(parse(list).findings).toHaveLength(1);
    expect(parse(`\`\`\`json\n${JSON.stringify(list)}\n\`\`\``).findings).toHaveLength(1);
    expect(
      parse(`[Child reviewer; untrusted handoff]\nLimits: {"active":2}.\n${JSON.stringify(list)}`)
        .findings,
    ).toHaveLength(1);
    expect(parse({ findings: list }).findings).toHaveLength(1);
  });

  it("an empty list is no findings; prose is an error", () => {
    expect(parse("[]").findings).toEqual([]);
    expect(() => parse("Looks fine to me.")).toThrow(/no findings list/u);
  });

  it("discards malformed entries and files that were not reviewed, counting them", () => {
    const result = parse([
      item(),
      item({ severity: "urgent" }),
      item({ file: "../../etc/passwd" }),
      item({ file: "src/other.ts" }),
      item({ line: 0 }),
      item({ line: 1.5 }),
      item({ title: "" }),
      "text",
    ]);
    expect(result.findings).toHaveLength(1);
    expect(result.rejected).toBe(7);
  });

  it("focus areas and the minimum severity are settings that change the result", () => {
    const reply = [item(), item({ category: "style", severity: "low", line: 4 })];
    expect(parse(reply).findings.map((f) => f.category)).toEqual(["bugs"]);
    expect(
      parse(reply, { ...DEFAULTS, focus: ["bugs", "style"] }).findings.map((f) => f.category),
    ).toEqual(["bugs", "style"]);
    const lows = [item({ severity: "low" }), item({ severity: "medium", line: 9 })];
    expect(parse(lows, { ...DEFAULTS, minSeverity: "medium" }).findings).toHaveLength(1);
  });

  it("keeps a suggestion only when it is a real change, and drops it when suggestions are off", () => {
    const patched = item({ old: "x / 0", new: "x" });
    expect(parse([patched]).findings[0]?.suggestion).toEqual({ old: "x / 0", new: "x" });
    expect(parse([item({ old: "x", new: "x" })]).findings[0]?.suggestion).toBeUndefined();
    expect(parse([item({ old: "", new: "x" })]).findings[0]?.suggestion).toBeUndefined();
    expect(
      parse([patched], { ...DEFAULTS, suggestions: false }).findings[0]?.suggestion,
    ).toBeUndefined();
  });
});

describe("arrange and prompt", () => {
  it("orders by severity then place, drops repeats and honours the limit", () => {
    const found = parse([
      item({ severity: "low", line: 1, title: "a" }),
      item({ severity: "critical", line: 9, title: "b" }),
      item({ severity: "critical", line: 2, title: "c" }),
      item({ severity: "critical", line: 2, title: "c" }),
    ]).findings;
    expect(arrange(found, 10).map((f) => [f.id, f.title])).toEqual([
      ["f1", "c"],
      ["f2", "b"],
      ["f3", "a"],
    ]);
    expect(arrange(found, 2)).toHaveLength(2);
  });

  it("the prompt follows the settings", () => {
    const batch = [{ path: "src/a.ts", diff: "DIFF-TEXT", deleted: false }];
    const base = prompt(batch, "uncommitted changes", DEFAULTS);
    expect(base).toContain("DIFF-TEXT");
    expect(base).toContain("at most 12 findings");
    expect(base).not.toContain("style:");
    const custom = prompt(batch, "x", {
      ...DEFAULTS,
      focus: ["style"],
      maxFindings: 3,
      suggestions: false,
    });
    expect(custom).toContain("style:");
    expect(custom).toContain("at most 3 findings");
    expect(custom).toContain("Do not propose patches");
  });
});
