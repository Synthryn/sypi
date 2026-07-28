import { beforeEach, describe, expect, it } from "vitest";
import { resetStateCache } from "../../core/index.ts";
import { createHarness } from "../../test/harness.ts";
import {
  type DecisionRow,
  readDecisions,
  readUpstreamState,
  recordDecision,
  setOutOfScopeCount,
  writeUpstreamState,
} from "./state.ts";

function row(overrides: Partial<DecisionRow> = {}): DecisionRow {
  return {
    version: "0.82.1",
    section: "Fixed",
    bucket: "security",
    summary: "Updated protobufjs to 7.6.5",
    upstreamRef: null,
    decision: "adopt",
    rationale: "closes an unpatched GHSA in our vendored copy",
    ticket: null,
    reviewedAt: "2026-07-28T09:00:00Z",
    ...overrides,
  };
}

describe("singleton state", () => {
  beforeEach(() => {
    resetStateCache();
    createHarness(); // sets a fresh temp PI_CODING_AGENT_DIR
  });

  it("is absent before first write", () => {
    expect(readUpstreamState()).toBeUndefined();
  });

  it("round-trips a write", () => {
    writeUpstreamState({
      lastReviewedVersion: "0.82.1",
      lastReviewedAt: "2026-07-28T09:00:00Z",
      sourceRepo: "earendil-works/pi",
      cadenceCron: "0 9 * * 1",
    });
    expect(readUpstreamState()).toEqual({
      lastReviewedVersion: "0.82.1",
      lastReviewedAt: "2026-07-28T09:00:00Z",
      sourceRepo: "earendil-works/pi",
      cadenceCron: "0 9 * * 1",
    });
  });
});

describe("decision rows", () => {
  beforeEach(() => {
    resetStateCache();
    createHarness();
  });

  it("rejects a blank rationale regardless of decision", () => {
    expect(() => recordDecision(row({ rationale: "" }))).toThrow(/rationale is mandatory/);
    expect(() => recordDecision(row({ decision: "decline", rationale: "   " }))).toThrow(
      /rationale is mandatory/,
    );
  });

  it("records a decline with a rationale exactly like an adopt — never silence", () => {
    recordDecision(
      row({ decision: "decline", rationale: "TUI-only change, out of our fork's scope" }),
    );
    const file = readDecisions("0.82.1");
    expect(file.rows).toHaveLength(1);
    expect(file.rows[0]?.decision).toBe("decline");
    expect(file.rows[0]?.rationale).toBe("TUI-only change, out of our fork's scope");
  });

  it("upserts by (section, bucket, summary) instead of duplicating", () => {
    recordDecision(row({ decision: "defer", rationale: "need to confirm impact first" }));
    recordDecision(row({ decision: "adopt", rationale: "confirmed, opening a ticket" }));
    const file = readDecisions("0.82.1");
    expect(file.rows).toHaveLength(1);
    expect(file.rows[0]?.decision).toBe("adopt");
  });

  it("keeps rows for different bullets separate", () => {
    recordDecision(row({ summary: "bullet one" }));
    recordDecision(row({ summary: "bullet two", bucket: "provider" }));
    expect(readDecisions("0.82.1").rows).toHaveLength(2);
  });

  it("tracks the out-of-scope rollup count independently of rows", () => {
    setOutOfScopeCount("0.82.1", 7);
    recordDecision(row());
    const file = readDecisions("0.82.1");
    expect(file.outOfScopeCount).toBe(7);
    expect(file.rows).toHaveLength(1);
  });
});
