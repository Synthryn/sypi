import { afterEach, describe, expect, it, vi } from "vitest";
import { FooterDataProvider } from "../src/core/footer-data-provider.ts";
import {
  nativeSelectionStatuses,
  setNativeSelectionStatusProvider,
} from "../src/core/native-selection-status.ts";

afterEach(() => {
  setNativeSelectionStatusProvider(undefined);
});

describe("native selection status bridge", () => {
  it("forwards settled reports to the package footer without starting another probe", () => {
    const settledReports = vi.fn<() => Array<{ id: string; layer: string }>>(() => [
      { id: "sqlite-vec", layer: "pure-js" },
    ]);
    setNativeSelectionStatusProvider(settledReports);

    const provider = new FooterDataProvider(process.cwd(), nativeSelectionStatuses);
    try {
      expect(provider.getCoreStatuses()).toEqual(
        new Map([["native", "sqlite-vec: fallback pure-js"]]),
      );
      expect(settledReports).toHaveBeenCalledTimes(2);
    } finally {
      provider.dispose();
    }
  });
});
