import { describe, expect, it } from "vitest";
import {
  formatMetaAddress,
  META_KIND_NAMES,
  parseMetaAddress,
  splitSelectors,
} from "../../../packages/protocol/src/meta-address.ts";

const ok = (token: string, kinds?: readonly string[]) => {
  const parsed = parseMetaAddress(token, kinds);
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.address;
};

describe("meta address grammar", () => {
  it("parses kind, path, query and range", () => {
    expect(ok("@agents/peers")).toEqual({ kind: "agents", path: ["peers"], query: {} });
    expect(ok("@session/abc-1?turns=-3&budget=4000")).toEqual({
      kind: "session",
      path: ["abc-1"],
      query: { turns: "-3", budget: "4000" },
    });
    expect(ok("@out/report.md:10-40")).toEqual({
      kind: "out",
      path: ["report.md"],
      query: {},
      range: { parts: [{ from: 10, to: 40 }] },
    });
    expect(ok("@out/a.txt:7").range).toEqual({ parts: [{ from: 7, to: 7 }] });
    expect(ok("@jobs").path).toEqual([]);
    expect(ok("@docs/").path).toEqual([]);
  });

  it("reads quoted names with spaces and a range after the quote", () => {
    const address = ok('@"out/my notes.md":3-9');
    expect(address.path).toEqual(["my notes.md"]);
    expect(address.range).toEqual({ parts: [{ from: 3, to: 9 }] });
    expect(formatMetaAddress(address)).toBe('@"out/my notes.md":3-9');
    expect(parseMetaAddress('@"out/oops').ok).toBe(false);
  });

  it("lets @./ name a file that is called like a kind", () => {
    expect(ok("@./agents")).toEqual({ kind: "file", path: ["agents"], query: {} });
    expect(ok("@./src/agents.ts:2-3").range).toEqual({ parts: [{ from: 2, to: 3 }] });
  });

  it("ignores sentence punctuation after an unquoted address, keeping the range", () => {
    expect(ok("@docs/composer.").path).toEqual(["composer"]);
    expect(ok("@out/log.txt:5-9,").range).toEqual({ parts: [{ from: 5, to: 9 }] });
    expect(ok("@jobs/j1)").kind).toBe("jobs");
  });

  it("names the kinds when the first segment is unknown", () => {
    const parsed = parseMetaAddress("@nothing/here");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.unknownKind).toBe(true);
    expect(META_KIND_NAMES).toEqual(expect.arrayContaining(["docs", "out", "jobs"]));
    expect(META_KIND_NAMES.length).toBeGreaterThanOrEqual(3);
    for (const kind of META_KIND_NAMES) expect(parsed.error).toContain(kind);
    expect(parsed.error).toContain("@./nothing");
    expect(ok("@notion/page/x", [...META_KIND_NAMES, "notion"]).kind).toBe("notion");
  });

  it("rejects ranges that cannot select lines and parent segments", () => {
    expect(parseMetaAddress("@out/a:0-3").ok).toBe(false);
    expect(parseMetaAddress("@out/a:9-3").ok).toBe(false);
    expect(parseMetaAddress("@docs/../x").ok).toBe(false);
  });
});

const selectorFailure = (token: string): string => {
  const parsed = parseMetaAddress(token);
  return parsed.ok ? "" : parsed.error;
};

describe("line selectors", () => {
  const range = (token: string) => ok(`@out/a${token}`).range;

  it("parses every form, and :raw before or after the lines", () => {
    expect(range(":5")).toEqual({ parts: [{ from: 5, to: 5 }] });
    expect(range(":5-9")).toEqual({ parts: [{ from: 5, to: 9 }] });
    expect(range(":10+20")).toEqual({ parts: [{ from: 10, to: 29 }] });
    expect(range(":50-")).toEqual({ parts: [{ from: 50, to: null }] });
    expect(range(":-30")).toEqual({ parts: [{ tail: 30 }] });
    expect(range(":1-12,40,-15")).toEqual({
      parts: [{ from: 1, to: 12 }, { from: 40, to: 40 }, { tail: 15 }],
    });
    expect(range(":raw")).toEqual({ parts: [], raw: true });
    expect(range(":raw:5-9")).toEqual({ parts: [{ from: 5, to: 9 }], raw: true });
    expect(range(":5-9:raw")).toEqual(range(":raw:5-9"));
  });

  it("round-trips through formatMetaAddress", () => {
    for (const token of ["@out/a:1-12,40,-15", "@out/a:7", "@out/a:50-", "@out/a:5-9:raw"])
      expect(formatMetaAddress(ok(token))).toBe(token);
  });

  it("names what is wrong with a bad selector", () => {
    const error = (token: string) => selectorFailure(`@out/a${token}`);
    expect(error(":0-3")).toContain("line 1");
    expect(error(":9-3")).toContain("ends before it starts");
    expect(error(":5+0")).toContain("N+K needs K");
    expect(error(":-0")).toContain("-N needs N");
    expect(error(":1,,3")).toContain("empty part");
    expect(error(":raw:raw")).toContain("twice");
    expect(error(":1-3:4-5")).toContain("commas");
    expect(error(":5-9-3")).toContain("N-M");
  });

  it("splits a plain file path without trimming punctuation, so a query keeps its brackets", () => {
    expect(splitSelectors("data.json?q=.a[0]")).toEqual({
      path: "data.json",
      query: { q: ".a[0]" },
    });
    expect(splitSelectors("notes.txt:-5:raw")).toEqual({
      path: "notes.txt",
      query: {},
      range: { parts: [{ tail: 5 }], raw: true },
    });
    expect(splitSelectors("notes.txt:0")).toHaveProperty("error");
  });
});
