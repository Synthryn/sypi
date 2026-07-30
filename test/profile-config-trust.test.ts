import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { writeProfile } from "../core/profile.ts";
import { readBudgetConfig } from "../extensions/sypi-budget/config.ts";
import { readCacheAuditConfig } from "../extensions/sypi-cacheaudit/config.ts";
import { readDriftConfig } from "../extensions/sypi-drift/config.ts";
import { readNetpeekConfig } from "../extensions/sypi-netpeek/config.ts";
import { readVerifyConfig } from "../extensions/sypi-verify/config.ts";
import { readViewConfig } from "../extensions/sypi-view/config.ts";
import { createHarness } from "./harness.ts";

describe("profile config trust", () => {
  it("uses a project profile layer only after project trust", () => {
    const harness = createHarness();
    writeProfile({
      name: "personal",
      budget: { prefixTokens: 10 },
      cacheaudit: { auto: false },
      drift: { detourThreshold: 3 },
      netpeek: { listLimit: 4 },
      verify: { gateTimeoutMs: 100 },
      view: { maxMdFiles: 5 },
    });
    const overrideDir = join(harness.cwd, ".sypi");
    mkdirSync(overrideDir, { recursive: true });
    writeFileSync(
      join(overrideDir, "profile.json"),
      JSON.stringify({
        budget: { prefixTokens: 20 },
        cacheaudit: { auto: true },
        drift: { detourThreshold: 6 },
        netpeek: { listLimit: 8 },
        verify: { gateTimeoutMs: 200 },
        view: { maxMdFiles: 10 },
      }),
    );

    expect(readBudgetConfig(harness.cwd, false).prefixTokens).toBe(10);
    expect(readCacheAuditConfig(harness.cwd, false).auto).toBe(false);
    expect(readDriftConfig(harness.cwd, false).detourThreshold).toBe(3);
    expect(readNetpeekConfig(harness.cwd, false).listLimit).toBe(4);
    expect(readVerifyConfig(harness.cwd, false).gateTimeoutMs).toBe(100);
    expect(readViewConfig(harness.cwd, false).maxMdFiles).toBe(5);

    expect(readBudgetConfig(harness.cwd, true).prefixTokens).toBe(20);
    expect(readCacheAuditConfig(harness.cwd, true).auto).toBe(true);
    expect(readDriftConfig(harness.cwd, true).detourThreshold).toBe(6);
    expect(readNetpeekConfig(harness.cwd, true).listLimit).toBe(8);
    expect(readVerifyConfig(harness.cwd, true).gateTimeoutMs).toBe(200);
    expect(readViewConfig(harness.cwd, true).maxMdFiles).toBe(10);
  });
});
