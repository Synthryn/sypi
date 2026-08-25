import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { bootstrapStartupSettings } from "../src/core/startup-bootstrap.ts";

describe("first-run project trust boundary", () => {
  let tempDir: string;
  let agentDir: string;
  let projectDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-first-run-project-trust-"));
    agentDir = join(tempDir, "agent");
    projectDir = join(tempDir, "project");
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
    writeFileSync(
      join(agentDir, "state.json"),
      JSON.stringify({ activeProfile: "personal" }),
      "utf8",
    );
    writeFileSync(
      join(agentDir, "profiles", "personal.json"),
      JSON.stringify({ settings: { theme: "dark" } }),
      "utf8",
    );
    writeFileSync(join(projectDir, ".sypi", "profile"), "untrusted\n", "utf8");
    writeFileSync(
      join(projectDir, ".sypi", "profile.json"),
      JSON.stringify({ settings: { theme: "light" } }),
      "utf8",
    );
    writeFileSync(
      join(projectDir, ".sypi", "settings.json"),
      JSON.stringify({ theme: "light" }),
      "utf8",
    );
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("uses global defaults and excludes project overrides before trust", () => {
    const bootstrap = bootstrapStartupSettings(projectDir, agentDir);

    expect(bootstrap.profileName).toBe("personal");
    expect(bootstrap.settingsManager.isProjectTrusted()).toBe(false);
    expect(bootstrap.settingsManager.getProjectSettings()).toEqual({});
    expect(bootstrap.settingsManager.getThemeSetting()).toBeUndefined();
    expect(bootstrap.settingsManager.getFirstRunState()).toEqual({
      status: "pending",
      defaults: { theme: "dark", shareAnalytics: false },
    });
  });
});
