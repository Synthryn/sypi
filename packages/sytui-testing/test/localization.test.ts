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

  it("executes authored JSX through scene, CellFrame, transaction, and writer stages", () => {
    const result = runLocalizationSuite(localizationCases);
    const staleScene = result.observations.find((observation) => observation.id === "semantic-01");
    const wrongClip = result.observations.find(
      (observation) => observation.id === "cell-layout-06",
    );
    const shortWrite = result.observations.find(
      (observation) => observation.id === "encoder-session-10",
    );

    expect(result.pipeline).toMatchObject({
      authoredKind: "view",
      sceneRevision: "2",
      frameColumns: 80,
      frameRows: 24,
    });
    expect(result.baseline.semantic.revision).toBe("2");
    expect(result.baseline["cell-layout"].viewportColumns).toBe("80");
    expect(result.baseline["encoder-session"].bytes).toMatch(/^encoded:[1-9][0-9]*$/u);
    expect(staleScene?.firstFailureStage).toBe("scene");
    expect(wrongClip?.firstFailureStage).toBe("cell-frame");
    expect(shortWrite?.firstFailureStage).toBe("write");
  });

  it("fails closed when an injected writer cannot produce a clean baseline", () => {
    const result = runLocalizationSuite(localizationCases, {
      writer: () => {
        throw new Error("injected writer failure");
      },
    });

    expect(result.fixtureValid).toBe(false);
    expect(result.pass).toBe(false);
    expect(result.fixtureErrors[0]).toContain("injected writer failure");
  });
});
