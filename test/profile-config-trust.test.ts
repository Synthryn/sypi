import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  createScopedSettingsReader,
  writeProfileDocument,
} from "../packages/coding-agent/src/core/profile.ts";
import { readBudgetConfig } from "../packages/extensions/core/sypi-budget/config.ts";
import { maxFiles } from "../packages/extensions/optional/sypi-view/src/index.ts";
import { createHarness } from "./harness.ts";

describe("profile config trust", () => {
  it("uses a project profile layer only after project trust", () => {
    const harness = createHarness();
    writeProfileDocument(harness.home, "personal", {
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

    const untrusted = createScopedSettingsReader({
      cwd: harness.cwd,
      agentDir: harness.home,
      projectTrusted: false,
    });
    expect(readBudgetConfig({ readScopedSettings: untrusted }).prefixTokens).toBe(10);
    expect(maxFiles({ readScopedSettings: untrusted })).toBe(5);

    const trusted = createScopedSettingsReader({
      cwd: harness.cwd,
      agentDir: harness.home,
      projectTrusted: true,
    });
    expect(readBudgetConfig({ readScopedSettings: trusted }).prefixTokens).toBe(20);
    expect(maxFiles({ readScopedSettings: trusted })).toBe(10);
  });
});
