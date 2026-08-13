import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS } from "../src/core/http-dispatcher.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";

function setEditorEnv(visual?: string, editor?: string): void {
  if (visual === undefined) delete process.env.VISUAL;
  else process.env.VISUAL = visual;
  if (editor === undefined) delete process.env.EDITOR;
  else process.env.EDITOR = editor;
}

describe("SettingsManager", () => {
  const testDir = mkdtempSync(join(tmpdir(), "sypi-settings-"));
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

  it("replaces complete scoped documents for the advanced JSON editor", async () => {
    const manager = SettingsManager.create(projectDir, agentDir);

    manager.replaceGlobalSettings({ theme: "maple", futureGlobalKey: { enabled: true } });
    manager.replaceProjectSettings({ quietStartup: true, futureProjectKey: ["one", "two"] });
    await manager.flush();

    expect(manager.getGlobalSettings()).toMatchObject({
      theme: "maple",
      futureGlobalKey: { enabled: true },
    });
    expect(manager.getProjectSettings()).toMatchObject({
      quietStartup: true,
      futureProjectKey: ["one", "two"],
    });
    expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))).toMatchObject({
      futureGlobalKey: { enabled: true },
    });
    expect(
      JSON.parse(readFileSync(join(projectDir, ".sypi", "settings.json"), "utf8")),
    ).toMatchObject({
      futureProjectKey: ["one", "two"],
    });
  });

  describe("preserves externally added settings", () => {
    it("removes legacy enabledModels when settings are next saved", async () => {
      // Create initial settings file
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          theme: "dark",
          defaultModel: "claude-sonnet",
        }),
      );

      // Create SettingsManager (simulates pi starting up)
      const manager = SettingsManager.create(projectDir, agentDir);

      // Simulate a legacy writer adding the removed field after startup.
      const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      currentSettings.enabledModels = ["claude-opus-4-5", "gpt-5.2-codex"];
      writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

      // User changes thinking level via Shift+Tab
      manager.setDefaultThinkingLevel("high");
      await manager.flush();

      // The next settings transaction deterministically removes legacy model scope.
      const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      expect(savedSettings).not.toHaveProperty("enabledModels");
      expect(savedSettings.defaultThinkingLevel).toBe("high");
      expect(savedSettings.theme).toBe("dark");
      expect(savedSettings.defaultModel).toBe("claude-sonnet");
    });

    it("should preserve custom settings when changing theme", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          defaultModel: "claude-sonnet",
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      // User adds custom settings externally
      const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      currentSettings.shellPath = "/bin/zsh";
      currentSettings.packages = ["/path/to/extension-package"];
      writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

      // User changes theme
      manager.setTheme("light");
      await manager.flush();

      // Verify all settings preserved
      const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      expect(savedSettings.shellPath).toBe("/bin/zsh");
      expect(savedSettings.packages).toEqual(["/path/to/extension-package"]);
      expect(savedSettings.theme).toBe("light");
    });

    it("should let in-memory changes override file changes for same key", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          theme: "dark",
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      // User externally sets thinking level to "low"
      const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      currentSettings.defaultThinkingLevel = "low";
      writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

      // But then changes it via UI to "high"
      manager.setDefaultThinkingLevel("high");
      await manager.flush();

      // In-memory change should win
      const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      expect(savedSettings.defaultThinkingLevel).toBe("high");
    });
  });

  describe("packages migration", () => {
    it("should migrate legacy extension paths into package sources", () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          extensions: ["/local/ext.ts", "./relative/ext.ts"],
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getPackages()).toEqual(["/local/ext.ts", "./relative/ext.ts"]);
      expect(manager.drainErrors()).toEqual([]);
    });

    it("should refuse legacy extension filter patterns", () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({ extensions: ["extensions", "-extensions/disabled.ts"] }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getPackages()).toEqual([]);
      expect(manager.drainErrors()[0]?.error.message).toContain(
        "install the extension package and use its profile gate",
      );
    });

    it("should handle packages with filtering objects", () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          packages: [
            "npm:simple-pkg",
            {
              source: "npm:shitty-extensions",
              extensions: ["extensions/oracle.ts"],
              skills: [],
            },
          ],
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      const packages = manager.getPackages();
      expect(packages).toHaveLength(2);
      expect(packages[0]).toBe("npm:simple-pkg");
      expect(packages[1]).toEqual({
        source: "npm:shitty-extensions",
        extensions: ["extensions/oracle.ts"],
        skills: [],
      });
    });

    it("moves the former telemetry package to the core setting", () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          packages: [
            "npm:other-package",
            "npm:@synthryn/sypi-telemetry@0.5.0",
            { source: "@synthryn/sypi-telemetry", extensions: ["index.js"] },
          ],
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getEnableTelemetry()).toBe(true);
      expect(manager.getPackages()).toEqual(["npm:other-package"]);
    });

    it("preserves an explicit disabled telemetry setting during package migration", () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          enableTelemetry: false,
          packages: ["npm:@synthryn/sypi-telemetry@0.5.0"],
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getEnableTelemetry()).toBe(false);
      expect(manager.getPackages()).toEqual([]);
    });
  });

  describe("reload", () => {
    it("should reload global settings from disk", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          theme: "dark",
          extensions: ["/before.ts"],
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      writeFileSync(
        settingsPath,
        JSON.stringify({
          theme: "light",
          extensions: ["/after.ts"],
          defaultModel: "claude-sonnet",
        }),
      );

      await manager.reload();

      expect(manager.getTheme()).toBe("light");
      expect(manager.getPackages()).toEqual(["/after.ts"]);
      expect(manager.getDefaultModel()).toBe("claude-sonnet");
    });

    it("should keep previous settings when file is invalid", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

      const manager = SettingsManager.create(projectDir, agentDir);

      writeFileSync(settingsPath, "{ invalid json");
      await manager.reload();

      expect(manager.getTheme()).toBe("dark");
    });
  });

  describe("theme setting", () => {
    it("stores slash-separated automatic theme settings separately from fixed theme names", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ theme: "light/dark" }));

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getTheme()).toBeUndefined();
      expect(manager.getThemeSetting()).toBe("light/dark");

      manager.setTheme("solarized-light/tokyo-night");
      await manager.flush();

      const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      expect(savedSettings.theme).toBe("solarized-light/tokyo-night");
    });

    it("stores appearance independently from theme identity", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getAppearanceMode()).toBe("dark");

      manager.setTheme("synthryn");
      manager.setAppearanceMode("dark");
      await manager.flush();

      const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
      expect(savedSettings).toMatchObject({ theme: "synthryn", ui: { appearance: "dark" } });
    });
  });

  describe("debug setting", () => {
    it("uses the launch flag as an opt-in override and persists the advanced toggle", async () => {
      const manager = SettingsManager.inMemory({ debug: false });

      expect(manager.getDebugEnabled({})).toBe(false);
      expect(manager.getDebugEnabled({ SYPI_DEBUG: "yes" })).toBe(true);

      manager.setDebugEnabled(true);
      await manager.flush();

      expect(manager.getGlobalSettings().debug).toBe(true);
      expect(manager.getDebugEnabled({ SYPI_DEBUG: "0" })).toBe(true);
    });
  });

  describe("composer history limit", () => {
    it("defaults malformed values and clamps numeric bounds", () => {
      expect(SettingsManager.inMemory().getComposerHistoryLimit()).toBe(100);
      expect(SettingsManager.inMemory({ composerHistoryLimit: -4 }).getComposerHistoryLimit()).toBe(
        0,
      );
      expect(
        SettingsManager.inMemory({ composerHistoryLimit: 14.9 }).getComposerHistoryLimit(),
      ).toBe(14);
      expect(
        SettingsManager.inMemory({ composerHistoryLimit: 900 }).getComposerHistoryLimit(),
      ).toBe(500);

      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ composerHistoryLimit: "unbounded" }),
      );
      expect(SettingsManager.create(projectDir, agentDir).getComposerHistoryLimit()).toBe(100);
    });

    it("persists the bounded value", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      manager.setComposerHistoryLimit(900);
      await manager.flush();

      expect(manager.getComposerHistoryLimit()).toBe(500);
      expect(
        JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")).composerHistoryLimit,
      ).toBe(500);
    });
  });

  describe("first-run reset", () => {
    it("clears the first-run receipt so the next launch replays onboarding", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({
          theme: "dark",
          firstRun: { completedAt: 1234, sceneRevision: 1, outcome: "completed" },
        }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getFirstRunState().status).toBe("complete");

      manager.resetFirstRun();
      await manager.flush();

      expect(manager.getFirstRunState().status).toBe("pending");
      const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      expect(savedSettings).not.toHaveProperty("firstRun");
      expect(savedSettings.theme).toBe("dark");
    });
  });

  describe("error tracking", () => {
    it("should collect and clear load errors via drainErrors", () => {
      const globalSettingsPath = join(agentDir, "settings.json");
      const projectSettingsPath = join(projectDir, ".sypi", "settings.json");
      writeFileSync(globalSettingsPath, "{ invalid global json");
      writeFileSync(projectSettingsPath, "{ invalid project json");

      const manager = SettingsManager.create(projectDir, agentDir);
      const errors = manager.drainErrors();

      expect(errors).toHaveLength(2);
      expect(errors.map((e) => e.scope).toSorted()).toEqual(["global", "project"]);
      expect(manager.drainErrors()).toEqual([]);
    });
  });

  describe("project trust", () => {
    it("should skip project settings when project is not trusted", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "global" }));
      writeFileSync(
        join(projectDir, ".sypi", "settings.json"),
        JSON.stringify({ theme: "project" }),
      );

      const manager = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });

      expect(manager.isProjectTrusted()).toBe(false);
      expect(manager.getTheme()).toBe("global");
      expect(manager.getProjectSettings()).toEqual({});
    });

    it("should reload project settings after trust changes to true", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "global" }));
      writeFileSync(
        join(projectDir, ".sypi", "settings.json"),
        JSON.stringify({ theme: "project" }),
      );
      const manager = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });

      manager.setProjectTrusted(true);

      expect(manager.isProjectTrusted()).toBe(true);
      expect(manager.getTheme()).toBe("project");
    });

    it("should fail project settings writes when project is not trusted", async () => {
      const projectSettingsPath = join(projectDir, ".sypi", "settings.json");
      writeFileSync(projectSettingsPath, JSON.stringify({ packages: ["npm:existing"] }));
      const manager = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });

      expect(() => manager.setProjectPackages(["npm:new"])).toThrow(
        "settings: project is not trusted; refusing to write project settings",
      );
      await manager.flush();

      expect(manager.getProjectSettings()).toEqual({});
      expect(JSON.parse(readFileSync(projectSettingsPath, "utf-8"))).toEqual({
        packages: ["npm:existing"],
      });
    });

    it("should read default project trust from global settings only", () => {
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ defaultProjectTrust: "always" }),
      );
      writeFileSync(
        join(projectDir, ".sypi", "settings.json"),
        JSON.stringify({ defaultProjectTrust: "never" }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getDefaultProjectTrust()).toBe("always");
    });

    it("should default invalid project trust settings to ask", () => {
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ defaultProjectTrust: "sometimes" }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getDefaultProjectTrust()).toBe("ask");
    });
  });

  describe("project settings directory creation", () => {
    it("should not create .sypi folder when only reading project settings", () => {
      // Create agent dir with global settings, but no project override directory
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

      // Delete the project override directory that beforeEach created
      rmSync(join(projectDir, ".sypi"), { recursive: true });

      // Create SettingsManager (reads both global and project settings)
      const manager = SettingsManager.create(projectDir, agentDir);

      // Project override directory should not be created just from reading
      expect(existsSync(join(projectDir, ".sypi"))).toBe(false);

      // Settings should still be loaded from global
      expect(manager.getTheme()).toBe("dark");
    });

    it("should create .sypi folder when writing project settings", async () => {
      // Create agent dir with global settings, but no project override directory
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

      // Delete the project override directory that beforeEach created
      rmSync(join(projectDir, ".sypi"), { recursive: true });

      const manager = SettingsManager.create(projectDir, agentDir);

      // Project override directory should not exist yet
      expect(existsSync(join(projectDir, ".sypi"))).toBe(false);

      // Write a project-specific setting
      manager.setProjectPackages([{ source: "npm:test-pkg" }]);
      await manager.flush();

      // Project override directory should now exist
      expect(existsSync(join(projectDir, ".sypi"))).toBe(true);

      // And settings file should be created
      expect(existsSync(join(projectDir, ".sypi", "settings.json"))).toBe(true);
    });
  });

  describe("httpIdleTimeoutMs", () => {
    it("should default to 5 minutes", () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getHttpIdleTimeoutMs()).toBe(DEFAULT_HTTP_IDLE_TIMEOUT_MS);
    });

    it("should use merged global and project settings", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ httpIdleTimeoutMs: 300000 }));
      writeFileSync(
        join(projectDir, ".sypi", "settings.json"),
        JSON.stringify({ httpIdleTimeoutMs: 0 }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getHttpIdleTimeoutMs()).toBe(0);
    });

    it("should reject invalid timeout values", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ httpIdleTimeoutMs: -1 }));
      const manager = SettingsManager.create(projectDir, agentDir);

      expect(() => manager.getHttpIdleTimeoutMs()).toThrow("settings: invalid httpIdleTimeoutMs");
    });
  });

  describe("externalEditor", () => {
    const originalVisual = process.env.VISUAL;
    const originalEditor = process.env.EDITOR;
    const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

    afterEach(() => {
      setEditorEnv(originalVisual, originalEditor);
      if (originalPlatform) {
        Object.defineProperty(process, "platform", originalPlatform);
      }
    });

    it("should resolve editor commands by precedence", () => {
      setEditorEnv("vim", "nano");
      expect(
        SettingsManager.inMemory({ externalEditor: "code --wait" }).getExternalEditorCommand(),
      ).toBe("code --wait");
      expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("vim");

      setEditorEnv(undefined, "emacs");
      expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("emacs");
    });

    it("should fall back to platform defaults", () => {
      setEditorEnv();
      Object.defineProperty(process, "platform", { value: "win32" });
      expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("notepad");

      Object.defineProperty(process, "platform", { value: "darwin" });
      expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("nano");

      Object.defineProperty(process, "platform", { value: "linux" });
      expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("nano");
    });
  });

  describe("toolOutputExpanded", () => {
    it("defaults to collapsed and persists expansion", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getToolOutputExpanded()).toBe(false);

      manager.setToolOutputExpanded(true);
      await manager.flush();

      expect(manager.getToolOutputExpanded()).toBe(true);
      const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
      expect(savedSettings.toolOutputExpanded).toBe(true);
    });

    it("treats malformed values as collapsed", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ toolOutputExpanded: "yes" }));

      expect(SettingsManager.create(projectDir, agentDir).getToolOutputExpanded()).toBe(false);
    });
  });

  describe("composerPlaceholder", () => {
    it("falls back when the stored value is malformed", () => {
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ composerPlaceholder: { text: "not a string" } }),
      );

      expect(SettingsManager.create(projectDir, agentDir).getComposerPlaceholder()).toBe(
        "Ask anything, edit files, run tools",
      );
    });

    it("defaults, sanitizes terminal control text, and restores the default", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getComposerPlaceholder()).toBe("Ask anything, edit files, run tools");

      manager.setComposerPlaceholder("\x1b[31m  Make this mine\r\nplease  \x1b[0m");
      await manager.flush();

      expect(manager.getComposerPlaceholder()).toBe("Make this mine please");
      expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))).toMatchObject({
        composerPlaceholder: "Make this mine please",
      });

      manager.setComposerPlaceholder(" \t\n ");
      await manager.flush();

      expect(manager.getComposerPlaceholder()).toBe("Ask anything, edit files, run tools");
      expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))).not.toHaveProperty(
        "composerPlaceholder",
      );
    });
  });

  describe("outputPad", () => {
    it("should default to 1 and persist binary values", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getOutputPad()).toBe(1);

      manager.setOutputPad(0);
      await manager.flush();

      expect(manager.getOutputPad()).toBe(0);
      const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
      expect(savedSettings.outputPad).toBe(0);
    });

    it("should treat unsupported outputPad values as default padding", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ outputPad: 2 }));

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getOutputPad()).toBe(1);
    });
  });

  describe("shellCommandPrefix", () => {
    it("should load shellCommandPrefix from settings", () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({ shellCommandPrefix: "shopt -s expand_aliases" }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getShellCommandPrefix()).toBe("shopt -s expand_aliases");
    });

    it("should return undefined when shellCommandPrefix is not set", () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

      const manager = SettingsManager.create(projectDir, agentDir);

      expect(manager.getShellCommandPrefix()).toBeUndefined();
    });

    it("should preserve shellCommandPrefix when saving unrelated settings", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(
        settingsPath,
        JSON.stringify({ shellCommandPrefix: "shopt -s expand_aliases" }),
      );

      const manager = SettingsManager.create(projectDir, agentDir);
      manager.setTheme("light");
      await manager.flush();

      const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
      expect(savedSettings.shellCommandPrefix).toBe("shopt -s expand_aliases");
      expect(savedSettings.theme).toBe("light");
    });
  });

  describe("getSessionDir", () => {
    it("should return undefined when not set", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getSessionDir()).toBeUndefined();
    });

    it("should return global sessionDir", () => {
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ sessionDir: "/tmp/sessions" }),
      );
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getSessionDir()).toBe("/tmp/sessions");
    });

    it("should return project sessionDir, overriding global", () => {
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ sessionDir: "/global/sessions" }),
      );
      writeFileSync(
        join(projectDir, ".sypi", "settings.json"),
        JSON.stringify({ sessionDir: "./sessions" }),
      );
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getSessionDir()).toBe("./sessions");
    });

    it("should expand ~ in sessionDir", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: "~/sessions" }));
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getSessionDir()).toBe(join(homedir(), "sessions"));
    });
  });

  describe("getShellPath", () => {
    it("should return undefined when not set", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getShellPath()).toBeUndefined();
    });

    it("should return an absolute shellPath unchanged", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ shellPath: "/bin/zsh" }));
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getShellPath()).toBe("/bin/zsh");
    });

    it("should expand ~ in shellPath", () => {
      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ shellPath: "~/.local/bin/agent-shell-sandbox" }),
      );
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getShellPath()).toBe(join(homedir(), ".local/bin/agent-shell-sandbox"));
    });

    it("should expand a bare ~ in shellPath", () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ shellPath: "~" }));
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getShellPath()).toBe(homedir());
    });
  });

  describe("update check", () => {
    it("defaults to enabled when unset", () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getUpdateCheckEnabled()).toBe(true);
    });

    it("persists the toggle to settings.json and reloads it", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);

      manager.setUpdateCheckEnabled(false);
      await manager.flush();

      const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
      expect(savedSettings.updateCheck).toBe(false);

      const reloaded = SettingsManager.create(projectDir, agentDir);
      expect(reloaded.getUpdateCheckEnabled()).toBe(false);
    });

    it("reads an explicit enabled value on reload", async () => {
      writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ updateCheck: true }));
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getUpdateCheckEnabled()).toBe(true);
    });
  });

  describe("working status", () => {
    it("defaults to visible when unset or malformed", () => {
      expect(SettingsManager.create(projectDir, agentDir).getShowWorkingStatus()).toBe(true);

      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ showWorkingStatus: "false" }),
      );
      expect(SettingsManager.create(projectDir, agentDir).getShowWorkingStatus()).toBe(true);
    });

    it("persists the visibility preference", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      manager.setShowWorkingStatus(false);
      await manager.flush();

      const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"));
      expect(savedSettings.showWorkingStatus).toBe(false);
      expect(SettingsManager.create(projectDir, agentDir).getShowWorkingStatus()).toBe(false);
    });
  });

  describe("GitHub star invite", () => {
    it("defaults to enabled and ignores malformed values", () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getShowStarInvite()).toBe(true);

      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ showStarInvite: "sometimes" }),
      );
      expect(SettingsManager.create(projectDir, agentDir).getShowStarInvite()).toBe(true);
    });

    it("persists the preference", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);

      manager.setShowStarInvite(false);
      await manager.flush();

      const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
      expect(savedSettings.showStarInvite).toBe(false);
      expect(SettingsManager.create(projectDir, agentDir).getShowStarInvite()).toBe(false);
    });
  });

  describe("surfaced settings setters", () => {
    it("persists proxy, editor, shell, session, network, and budget settings", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      manager.setHttpProxy("http://127.0.0.1:8080");
      manager.setExternalEditorCommand("code --wait");
      manager.setShellPath("/bin/zsh");
      manager.setShellCommandPrefix("shopt -s expand_aliases");
      manager.setNpmCommand(["mise", "exec", "node@20", "--", "npm"]);
      manager.setSessionDir("/tmp/sessions");
      manager.setCodeBlockIndent("    ");
      manager.setWebSocketConnectTimeoutMs(30_000);
      manager.setThinkingBudgets({ low: 2048, high: 32768 });
      manager.setCompactionReserveTokens(8192);
      manager.setCompactionKeepRecentTokens(10_000);
      manager.setBranchSummarySkipPrompt(true);
      manager.setBranchSummaryReserveTokens(4096);
      manager.setMotionLevel("reduced");
      manager.setDiscoveryEnabled(false);
      manager.setDiscoveryAllowUntrusted(true);
      await manager.flush();

      const reloaded = SettingsManager.create(projectDir, agentDir);
      expect(reloaded.getHttpProxy()).toBe("http://127.0.0.1:8080");
      expect(reloaded.getExternalEditorCommandSetting()).toBe("code --wait");
      expect(reloaded.getShellPath()).toBe("/bin/zsh");
      expect(reloaded.getShellCommandPrefix()).toBe("shopt -s expand_aliases");
      expect(reloaded.getNpmCommand()).toEqual(["mise", "exec", "node@20", "--", "npm"]);
      expect(reloaded.getSessionDir()).toBe("/tmp/sessions");
      expect(reloaded.getCodeBlockIndent()).toBe("    ");
      expect(reloaded.getWebSocketConnectTimeoutMs()).toBe(30_000);
      expect(reloaded.getThinkingBudgets()).toEqual({ low: 2048, high: 32768 });
      expect(reloaded.getCompactionReserveTokens()).toBe(8192);
      expect(reloaded.getCompactionKeepRecentTokens()).toBe(10_000);
      expect(reloaded.getBranchSummarySkipPrompt()).toBe(true);
      expect(reloaded.getBranchSummarySettings().reserveTokens).toBe(4096);
      expect(reloaded.getMotionLevel({})).toBe("reduced");
      expect(reloaded.getDiscoverySettings()).toMatchObject({
        enabled: false,
        allowUntrusted: true,
      });
    });

    it("clears optional values when set to undefined", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      manager.setHttpProxy("http://127.0.0.1:8080");
      manager.setProviderRetryTimeoutMs(60_000);
      manager.setProviderRetryMaxRetries(2);
      manager.setExternalEditorCommand("code --wait");
      manager.setSessionDir("/tmp/sessions");
      await manager.flush();

      manager.setHttpProxy(undefined);
      manager.setProviderRetryTimeoutMs(undefined);
      manager.setProviderRetryMaxRetries(undefined);
      manager.setExternalEditorCommand(undefined);
      manager.setSessionDir(undefined);
      await manager.flush();

      const reloaded = SettingsManager.create(projectDir, agentDir);
      expect(reloaded.getHttpProxy()).toBeUndefined();
      expect(reloaded.getProviderRetrySettings().timeoutMs).toBeUndefined();
      expect(reloaded.getProviderRetrySettings().maxRetries).toBeUndefined();
      expect(reloaded.getExternalEditorCommandSetting()).toBeUndefined();
      expect(reloaded.getSessionDir()).toBeUndefined();
    });

    it("writes retry and compaction budgets through the group setters", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getRetryFailoverModels()).toEqual([]);
      manager.setRetryMaxRetries(5);
      manager.setRetryBaseDelayMs(1000);
      manager.setRetryFailoverModels([" faux/backup ", "faux/backup", ""]);
      manager.setProviderRetryMaxRetryDelayMs(0);
      manager.setCompactionReserveTokens(65_536);
      await manager.flush();

      const reloaded = SettingsManager.create(projectDir, agentDir);
      expect(reloaded.getRetrySettings().maxRetries).toBe(5);
      expect(reloaded.getRetrySettings().baseDelayMs).toBe(1000);
      expect(reloaded.getRetryFailoverModels()).toEqual(["faux/backup"]);
      expect(reloaded.getProviderRetrySettings().maxRetryDelayMs).toBe(0);
      expect(reloaded.getCompactionReserveTokens()).toBe(65_536);

      reloaded.setRetryFailoverModels([]);
      await reloaded.flush();
      expect(reloaded.getRetryFailoverModels()).toEqual([]);
    });
  });

  describe("working indicator", () => {
    it("defaults to derived", () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getWorkingIndicator()).toBe("derived");
    });

    it("persists model-intent and reloads it", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      manager.setWorkingIndicator("model-intent");
      await manager.flush();

      const reloaded = SettingsManager.create(projectDir, agentDir);
      expect(reloaded.getWorkingIndicator()).toBe("model-intent");
    });

    it("falls back to derived when the setting is absent", async () => {
      const settingsPath = join(agentDir, "settings.json");
      writeFileSync(settingsPath, JSON.stringify({ steeringMode: "all" }));
      const manager = SettingsManager.create(projectDir, agentDir);
      expect(manager.getWorkingIndicator()).toBe("derived");
    });
  });

  describe("tool execution mode", () => {
    it("defaults malformed or absent values to parallel", () => {
      expect(SettingsManager.create(projectDir, agentDir).getToolExecutionMode()).toBe("parallel");

      writeFileSync(
        join(agentDir, "settings.json"),
        JSON.stringify({ toolExecution: "interleaved" }),
      );
      expect(SettingsManager.create(projectDir, agentDir).getToolExecutionMode()).toBe("parallel");
    });

    it("persists sequential execution", async () => {
      const manager = SettingsManager.create(projectDir, agentDir);
      manager.setToolExecutionMode("sequential");
      await manager.flush();

      expect(SettingsManager.create(projectDir, agentDir).getToolExecutionMode()).toBe(
        "sequential",
      );
    });
  });
});
