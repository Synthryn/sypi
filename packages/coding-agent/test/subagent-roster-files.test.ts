import { describe, expect, it } from "vitest";
import {
  parseSubagentRosterTools,
  rewriteSubagentRosterTools,
} from "../src/core/subagent-roster-files.ts";

describe("subagent roster files", () => {
  it("preserves the roster body while isolating a profile override", () => {
    const source = "---\nname: planner\ntools: read, grep\n---\n\nPlan work.\n";
    const edited = rewriteSubagentRosterTools(source, "work", ["read", "bash"]);
    expect(edited).toContain("Plan work.");
    expect(parseSubagentRosterTools(edited ?? "")).toEqual({
      base: ["read", "grep"],
      work: ["read", "bash"],
    });
  });
});
