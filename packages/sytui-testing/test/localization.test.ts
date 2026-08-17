import localizationCases from "./fixtures/localization-cases.json" with { type: "json" };
import { describe, expect, it } from "vitest";

import {
  createLocalizationBaseline,
  runLocalizationSuite,
  serializeLocalizationEvidence,
} from "../src/localization.ts";

describe("SyTUI evidence localization", () => {
  it("localizes at least 28 of 30 isolated defects", () => {
    const result = runLocalizationSuite(localizationCases);

    expect(result.pass).toBe(true);
    expect(result.total).toBe(30);
    expect(result.passed).toBeGreaterThanOrEqual(28);
    expect(result.counts).toEqual({ semantic: 10, "cell-layout": 10, "encoder-session": 10 });
    expect(result.observations.every((observation) => observation.pass)).toBe(true);
  });

  it("keeps the baseline deterministic and rejects an incomplete fixture", () => {
    const first = serializeLocalizationEvidence(createLocalizationBaseline());
    const second = serializeLocalizationEvidence(createLocalizationBaseline());
    const result = runLocalizationSuite(localizationCases.slice(0, 29));

    expect(first).toBe(second);
    expect(result.pass).toBe(false);
    expect(result.fixtureErrors).toContain("expected 30 cases, received 29");
  });
});
