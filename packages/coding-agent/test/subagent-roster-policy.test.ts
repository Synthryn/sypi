import { describe, expect, it } from "vitest";
import { lintRosterTools, rosterKnownTools, resolveTools } from "../src/index.ts";

describe("subagent roster policy", () => {
  it("resolves a profile list before the base fallback", () => {
    expect(resolveTools({ base: ["read"], work: ["grep"] }, "work")).toEqual(["grep"]);
    expect(resolveTools({ base: ["read"] }, "personal")).toEqual(["read"]);
  });

  it("keeps shipped optional capabilities valid and identifies real misses", () => {
    const known = rosterKnownTools(["custom"]);
    expect(known.has("codegraph")).toBe(true);
    expect(
      lintRosterTools(
        "reviewer.md",
        { base: ["read"], work: ["missing"] },
        known,
        new Set(["personal", "work"]),
        "work",
      ),
    ).toEqual(['roster: reviewer.md — unknown tool "missing" (work)']);
  });
});
