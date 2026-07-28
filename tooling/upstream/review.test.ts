import { describe, expect, it } from "vitest";
import type { ChangelogVersionEntry } from "./changelog.ts";
import { outOfScopeRollupLine, triageVersion, unrecordedCandidates } from "./review.ts";
import type { DecisionFile } from "./state.ts";

const ENTRY: ChangelogVersionEntry = {
  version: "0.82.1",
  sections: [
    {
      heading: "Fixed",
      bullets: [
        "Updated protobufjs to 7.6.5", // security (unexplained bump)
        "Reworded the /login help text", // oauth
        "Fixed a spinner flicker in the status bar", // out of scope
      ],
    },
    {
      heading: "Breaking Changes",
      bullets: ["Renamed pi.registerTool's schema field to inputSchema"], // protocol (heading)
    },
  ],
};

describe("triageVersion", () => {
  it("splits in-scope candidates from an out-of-scope rollup count", () => {
    const triage = triageVersion(ENTRY);
    expect(triage.outOfScopeCount).toBe(1);
    expect(triage.candidates).toHaveLength(3);
    expect(triage.candidates.map((c) => c.bucket)).toEqual(["security", "oauth", "protocol"]);
  });

  it("never drops a bullet — every bullet is either a candidate or counted out-of-scope", () => {
    const triage = triageVersion(ENTRY);
    const totalBullets = ENTRY.sections.reduce((n, s) => n + s.bullets.length, 0);
    // candidates.length can exceed totalBullets (multi-bucket bullets); this
    // entry has none, so the two counts plus skip must equal it exactly.
    expect(triage.candidates.length + triage.outOfScopeCount).toBe(totalBullets);
  });

  it("formats a single rollup line per version", () => {
    expect(outOfScopeRollupLine(triageVersion(ENTRY))).toBe(
      "0.82.1: 1 out-of-scope bullet(s) skipped",
    );
  });
});

describe("unrecordedCandidates", () => {
  const empty: DecisionFile = { version: "0.82.1", rows: [], outOfScopeCount: 0 };

  it("is the full candidate list when nothing has been recorded", () => {
    const triage = triageVersion(ENTRY);
    expect(unrecordedCandidates(triage.candidates, empty)).toHaveLength(3);
  });

  it("shrinks as decisions get recorded, by the same (section, bucket, summary) identity", () => {
    const triage = triageVersion(ENTRY);
    const recorded: DecisionFile = {
      version: "0.82.1",
      outOfScopeCount: 1,
      rows: [
        {
          version: "0.82.1",
          section: "Fixed",
          bucket: "security",
          summary: "Updated protobufjs to 7.6.5",
          upstreamRef: null,
          decision: "adopt",
          rationale: "GHSA in protobufjs, take the patched version",
          ticket: null,
          reviewedAt: "2026-07-28T09:00:00Z",
        },
      ],
    };
    const pending = unrecordedCandidates(triage.candidates, recorded);
    expect(pending).toHaveLength(2);
    expect(pending.map((c) => c.bucket)).toEqual(["oauth", "protocol"]);
  });

  it("is empty once every candidate has a matching row", () => {
    const triage = triageVersion(ENTRY);
    const recorded: DecisionFile = {
      version: "0.82.1",
      outOfScopeCount: 1,
      rows: triage.candidates.map((c) => ({
        ...c,
        upstreamRef: null,
        decision: "decline" as const,
        rationale: "not applicable to our fork",
        ticket: null,
        reviewedAt: "2026-07-28T09:00:00Z",
      })),
    };
    expect(unrecordedCandidates(triage.candidates, recorded)).toEqual([]);
  });
});
