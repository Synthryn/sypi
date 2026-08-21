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

  it("records the first changed artifact while allowing downstream propagation", () => {
    const result = runLocalizationSuite(localizationCases);
    const semantic = result.observations.find((observation) => observation.id === "semantic-01");
    const layout = result.observations.find((observation) => observation.id === "cell-layout-01");
    const session = result.observations.find(
      (observation) => observation.id === "encoder-session-01",
    );

    expect(semantic?.firstFailureLayer).toBe("semantic");
    expect(semantic?.changedLayers).toContain("cell-layout");
    expect(layout?.firstFailureLayer).toBe("cell-layout");
    expect(layout?.changedLayers).not.toContain("semantic");
    expect(session?.firstFailureLayer).toBe("encoder-session");
    expect(session?.changedLayers).toEqual(["encoder-session"]);
  });

  it("fails closed when a seeded case targets an unavailable path", () => {
    const invalid = localizationCases.toSpliced(0, 1, {
      ...localizationCases[0],
      field: "unavailable-path",
    });
    const result = runLocalizationSuite(invalid);

    expect(result.fixtureValid).toBe(false);
    expect(result.pass).toBe(false);
    expect(result.observations).toEqual([]);
    expect(result.fixtureErrors[0]).toContain("targets unavailable semantic field");
  });
});
