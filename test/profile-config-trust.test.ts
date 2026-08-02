import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeProfile } from "../core/profile.ts";
import { readBudgetConfig } from "../extensions/sypi-budget/config.ts";
import { readViewConfig } from "../extensions/sypi-view/config.ts";
import { createHarness } from "./harness.ts";

describe("profile config trust", () => {
  it("uses a project profile layer only after project trust", () => {
    const harness = createHarness();
    writeProfile({
      name: "personal",
      budget: { prefixTokens: 10 },
      view: { maxMdFiles: 5 },
    });
    const overrideDir = join(harness.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(
      join(overrideDir, "profile.json"),
      JSON.stringify({
        budget: { prefixTokens: 20 },
        view: { maxMdFiles: 10 },
      }),
    );

    expect(readBudgetConfig(harness.cwd, false).prefixTokens).toBe(10);
    expect(readViewConfig(harness.cwd, false).maxMdFiles).toBe(5);

    expect(readBudgetConfig(harness.cwd, true).prefixTokens).toBe(20);
    expect(readViewConfig(harness.cwd, true).maxMdFiles).toBe(10);
  });
});
