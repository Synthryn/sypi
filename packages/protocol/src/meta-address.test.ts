import { describe, expect, it } from "vitest";
import {
  formatMetaAddress,
  META_KIND_NAMES,
  parseMetaAddress,
  scanMetaAddresses,
} from "./meta-address.ts";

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
      range: { from: 10, to: 40 },
    });
    expect(ok("@out/a.txt:7").range).toEqual({ from: 7 });
    expect(ok("@jobs").path).toEqual([]);
    expect(ok("@docs/").path).toEqual([]);
  });

  it("reads quoted names with spaces and a range after the quote", () => {
    const address = ok('@"out/my notes.md":3-9');
    expect(address.path).toEqual(["my notes.md"]);
    expect(address.range).toEqual({ from: 3, to: 9 });
    expect(formatMetaAddress(address)).toBe('@"out/my notes.md":3-9');
    expect(parseMetaAddress('@"out/oops').ok).toBe(false);
  });

  it("lets @./ name a file that is called like a kind", () => {
    expect(ok("@./agents")).toEqual({ kind: "file", path: ["agents"], query: {} });
    expect(ok("@./src/agents.ts:2-3").range).toEqual({ from: 2, to: 3 });
  });

  it("ignores sentence punctuation after an unquoted address, keeping the range", () => {
    expect(ok("@docs/composer.").path).toEqual(["composer"]);
    expect(ok("@out/log.txt:5-9,").range).toEqual({ from: 5, to: 9 });
    expect(ok("@jobs/j1)").kind).toBe("jobs");
  });

  it("names the kinds when the first segment is unknown", () => {
    const parsed = parseMetaAddress("@nothing/here");
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.unknownKind).toBe(true);
    for (const kind of META_KIND_NAMES) expect(parsed.error).toContain(kind);
    expect(parsed.error).toContain("@./nothing");
    expect(ok("@notion/page/x", [...META_KIND_NAMES, "notion"]).kind).toBe("notion");
  });

  it("rejects ranges that cannot select lines and parent segments", () => {
    expect(parseMetaAddress("@out/a:0-3").ok).toBe(false);
    expect(parseMetaAddress("@out/a:9-3").ok).toBe(false);
    expect(parseMetaAddress("@docs/../x").ok).toBe(false);
  });

  it("finds addresses in a prompt and leaves other @words alone", () => {
    const found = scanMetaAddresses("see @agents/peers and @alice, plus @out/a.md:1-2.");
    expect(found.map((a) => a.kind)).toEqual(["agents", "out"]);
  });
});
