import { describe, expect, it } from "vitest";
import { compareSemver, parseChangelog, versionsSince } from "./changelog.ts";

const SAMPLE = `# Changelog

## [0.82.1] - 2026-07-28

### Fixed
- Updated protobufjs to 7.6.5
- Fixed GHSA-j3f2-48v5-ccww denial of service in the SSE parser

### Breaking Changes
- Renamed \`pi.registerTool\` options field \`schema\` to \`inputSchema\`

## [0.82.0] - 2026-07-26

### Added
- Added Kimi K2 to the model catalog

### Changed
- Reworded the /login help text
`;

describe("parseChangelog", () => {
  it("splits entries by version, sections by heading, bullets within", () => {
    const entries = parseChangelog(SAMPLE);
    expect(entries.map((e) => e.version)).toEqual(["0.82.1", "0.82.0"]);

    const latest = entries[0];
    expect(latest?.sections.map((s) => s.heading)).toEqual(["Fixed", "Breaking Changes"]);
    expect(latest?.sections[0]?.bullets).toEqual([
      "Updated protobufjs to 7.6.5",
      "Fixed GHSA-j3f2-48v5-ccww denial of service in the SSE parser",
    ]);
  });

  it("ignores content before the first version header", () => {
    const entries = parseChangelog("# Changelog\n\nsome preamble\n\n## [1.0.0]\n### Added\n- x\n");
    expect(entries).toHaveLength(1);
    expect(entries[0]?.sections[0]?.bullets).toEqual(["x"]);
  });

  it("returns an empty list for a changelog with no version headers", () => {
    expect(parseChangelog("nothing here")).toEqual([]);
  });
});

describe("compareSemver / versionsSince", () => {
  it("orders by major, then minor, then patch", () => {
    expect(compareSemver("0.82.1", "0.82.0")).toBeGreaterThan(0);
    expect(compareSemver("0.82.0", "0.82.1")).toBeLessThan(0);
    expect(compareSemver("0.82.0", "0.82.0")).toBe(0);
    expect(compareSemver("1.0.0", "0.99.99")).toBeGreaterThan(0);
  });

  it("returns only entries newer than lastReviewed, oldest first", () => {
    const entries = parseChangelog(SAMPLE);
    const since = versionsSince(entries, "0.81.9");
    expect(since.map((e) => e.version)).toEqual(["0.82.0", "0.82.1"]);
  });

  it("returns nothing when already caught up", () => {
    const entries = parseChangelog(SAMPLE);
    expect(versionsSince(entries, "0.82.1")).toEqual([]);
  });
});
