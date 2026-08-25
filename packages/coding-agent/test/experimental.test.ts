import { afterEach, describe, expect, it } from "vitest";
import { areExperimentalFeaturesEnabled } from "../src/core/experimental.ts";

describe("areExperimentalFeaturesEnabled", () => {
  const originalSypiExperimental = process.env.SYPI_EXPERIMENTAL;

  afterEach(() => {
    if (originalSypiExperimental === undefined) {
      delete process.env.SYPI_EXPERIMENTAL;
    } else {
      process.env.SYPI_EXPERIMENTAL = originalSypiExperimental;
    }
  });

  it("returns false when SYPI_EXPERIMENTAL is unset", () => {
    delete process.env.SYPI_EXPERIMENTAL;

    expect(areExperimentalFeaturesEnabled()).toBe(false);
  });

  it("returns false when SYPI_EXPERIMENTAL is empty", () => {
    process.env.SYPI_EXPERIMENTAL = "";

    expect(areExperimentalFeaturesEnabled()).toBe(false);
  });

  it("returns true when SYPI_EXPERIMENTAL is set to 1", () => {
    process.env.SYPI_EXPERIMENTAL = "1";

    expect(areExperimentalFeaturesEnabled()).toBe(true);
  });

  it("returns false when SYPI_EXPERIMENTAL is set to 0", () => {
    process.env.SYPI_EXPERIMENTAL = "0";

    expect(areExperimentalFeaturesEnabled()).toBe(false);
  });

  it("returns false when SYPI_EXPERIMENTAL is set to a non-1 value", () => {
    process.env.SYPI_EXPERIMENTAL = "true";

    expect(areExperimentalFeaturesEnabled()).toBe(false);
  });
});
