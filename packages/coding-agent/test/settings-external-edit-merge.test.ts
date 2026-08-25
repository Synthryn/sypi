import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SettingsManager } from "../src/core/settings-manager.ts";

/**
 * A settings file can change under a running session, so save() may only write
 * back the fields the session itself modified. Writing the whole in-memory copy
 * would silently revert an edit the user made in their editor.
 */
describe("SettingsManager external edit merge", () => {
  const testDir = mkdtempSync(join(tmpdir(), "sypi-settings-external-edit-"));
  const agentDir = join(testDir, "agent");
  const projectDir = join(testDir, "project");

  beforeEach(() => {
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true });
    }
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(join(projectDir, ".sypi"), { recursive: true });
  });

  afterEach(() => {
    if (existsSync(testDir)) {
      rmSync(testDir, { recursive: true });
    }
  });

  it("keeps an externally emptied packages array when an unrelated setting is saved", async () => {
    const settingsPath = join(agentDir, "settings.json");

    writeFileSync(
      settingsPath,
      JSON.stringify({
        theme: "dark",
        packages: ["npm:example-mcp-adapter"],
      }),
    );

    const manager = SettingsManager.create(projectDir, agentDir);
    expect(manager.getPackages()).toEqual(["npm:example-mcp-adapter"]);

    const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
    currentSettings.packages = [];
    writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

    expect(JSON.parse(readFileSync(settingsPath, "utf-8")).packages).toEqual([]);

    manager.setTheme("light");
    await manager.flush();

    const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));

    expect(savedSettings.packages).toEqual([]);
    expect(savedSettings.theme).toBe("light");
  });

  it("migrates externally changed legacy extensions when an unrelated setting is saved", async () => {
    const settingsPath = join(agentDir, "settings.json");

    writeFileSync(
      settingsPath,
      JSON.stringify({
        theme: "dark",
        extensions: ["/old/extension.ts"],
      }),
    );

    const manager = SettingsManager.create(projectDir, agentDir);

    const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
    currentSettings.extensions = ["/new/extension.ts"];
    writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

    manager.setDefaultThinkingLevel("high");
    await manager.flush();

    const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));

    expect(savedSettings.extensions).toBeUndefined();
    expect(savedSettings.packages).toEqual(["/new/extension.ts"]);
  });

  it("keeps an external project settings change when an unrelated project field is updated", async () => {
    const projectSettingsPath = join(projectDir, ".sypi", "settings.json");
    writeFileSync(
      projectSettingsPath,
      JSON.stringify({
        extensions: ["./old-extension.ts"],
        prompts: ["./old-prompt.md"],
      }),
    );

    const manager = SettingsManager.create(projectDir, agentDir);

    const currentProjectSettings = JSON.parse(readFileSync(projectSettingsPath, "utf-8"));
    currentProjectSettings.prompts = ["./new-prompt.md"];
    writeFileSync(projectSettingsPath, JSON.stringify(currentProjectSettings, null, 2));

    manager.setProjectPackages(["./updated-extension-package"]);
    await manager.flush();

    const savedProjectSettings = JSON.parse(readFileSync(projectSettingsPath, "utf-8"));
    expect(savedProjectSettings.prompts).toEqual(["./new-prompt.md"]);
    expect(savedProjectSettings.extensions).toBeUndefined();
    expect(savedProjectSettings.packages).toEqual(["./updated-extension-package"]);
  });

  it("lets an in-session change win over an external one on the same project field", async () => {
    const projectSettingsPath = join(projectDir, ".sypi", "settings.json");
    writeFileSync(
      projectSettingsPath,
      JSON.stringify({
        extensions: ["./initial-extension.ts"],
      }),
    );

    const manager = SettingsManager.create(projectDir, agentDir);

    const currentProjectSettings = JSON.parse(readFileSync(projectSettingsPath, "utf-8"));
    currentProjectSettings.extensions = ["./external-extension.ts"];
    writeFileSync(projectSettingsPath, JSON.stringify(currentProjectSettings, null, 2));

    manager.setProjectPackages(["./in-memory-extension-package"]);
    await manager.flush();

    const savedProjectSettings = JSON.parse(readFileSync(projectSettingsPath, "utf-8"));
    expect(savedProjectSettings.extensions).toBeUndefined();
    expect(savedProjectSettings.packages).toEqual(["./in-memory-extension-package"]);
  });
});
