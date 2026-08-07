import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { shouldRunFirstTimeSetup } from "../src/cli/startup-ui.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

vi.mock("../src/config.ts", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...(actual as Record<string, unknown>),
    PACKAGE_NAME: "@example/other-coding-agent",
  };
});

describe("shouldRunFirstTimeSetup in forked distributions", () => {
  const originalSypiExperimental = process.env.SYPI_EXPERIMENTAL;
  let tempDir: string;
  let projectDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-first-time-setup-fork-"));
    projectDir = join(tempDir, "project");
    mkdirSync(projectDir, { recursive: true });
    process.env.SYPI_EXPERIMENTAL = "1";
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalSypiExperimental === undefined) {
      delete process.env.SYPI_EXPERIMENTAL;
    } else {
      process.env.SYPI_EXPERIMENTAL = originalSypiExperimental;
    }
  });

  it("returns false for a forked package", () => {
    expect(shouldRunFirstTimeSetup(SettingsManager.create(projectDir, tempDir))).toBe(false);
  });
});
