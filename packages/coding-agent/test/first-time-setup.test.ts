import {
  type RenderContext,
  type RenderedRegion,
  setKeybindings,
  TUI,
  visibleWidth,
} from "@synthryn/sypi-tui";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  firstRunStartupAction,
  persistFirstTimeSetup,
  resolveFirstTimeSetupLaunch,
  resolveStartupChoiceTheme,
  resolveStartupTheme,
  shouldRunFirstTimeSetup,
} from "../src/cli/startup-ui.ts";
import { ENV_AGENT_DIR } from "../src/config.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { createScopedSettingsReader } from "../src/core/profile.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { InMemorySettingsStorage } from "../src/core/settings-storage.ts";
import { bootstrapStartupSettings, seedStartupProfiles } from "../src/core/startup-bootstrap.ts";
import {
  BUNDLED_STARTER_PROFILE_NAMES,
  BUNDLED_STARTER_PROFILES,
  DEFAULT_STARTER_PROFILE,
} from "../src/core/starter-profiles.ts";
import { ONBOARDING_MOTION } from "../src/core/tui/motion.ts";
import {
  FirstTimeSetupComponent,
  type FirstTimeSetupResult,
} from "../src/modes/interactive/components/first-time-setup.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";

const ESC = "\u{1b}";
const ANSI_SGR = new RegExp(`${ESC}\\[[0-9;]*m`, "gu");

function plain(line: string): string {
  return line.replace(ANSI_SGR, "");
}

function runSetup(keys: readonly string[]): FirstTimeSetupResult | undefined {
  let submitted: FirstTimeSetupResult | undefined;
  const component = new FirstTimeSetupComponent({
    detectedTheme: "dark",
    motionLevel: "none",
    onThemePreview: () => undefined,
    onSubmit: (result) => {
      submitted = result;
    },
    onCancel: () => undefined,
  });
  for (const key of keys) component.handleInput(key);
  return submitted;
}

function createSetupAtRows(rows: number): FirstTimeSetupComponent {
  return new FirstTimeSetupComponent({
    detectedTheme: "dark",
    motionLevel: "none",
    viewportRows: () => rows,
    onThemePreview: () => undefined,
    onSubmit: () => undefined,
    onCancel: () => undefined,
  });
}

function firstContentLine(lines: readonly string[]): number {
  return lines.findIndex((line) => line.trim() !== "");
}

describe("shouldRunFirstTimeSetup", () => {
  const originalSypiExperimental = process.env.SYPI_EXPERIMENTAL;
  const originalAgentDir = process.env[ENV_AGENT_DIR];
  let tempDir: string;
  let settingsPath: string;
  let projectDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-first-time-setup-"));
    settingsPath = join(tempDir, "settings.json");
    projectDir = join(tempDir, "project");
    mkdirSync(projectDir, { recursive: true });
    delete process.env.SYPI_EXPERIMENTAL;
    Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
    if (originalSypiExperimental === undefined) {
      delete process.env.SYPI_EXPERIMENTAL;
    } else {
      process.env.SYPI_EXPERIMENTAL = originalSypiExperimental;
    }
    if (originalAgentDir === undefined) {
      Reflect.deleteProperty(process.env, ENV_AGENT_DIR);
    } else {
      process.env[ENV_AGENT_DIR] = originalAgentDir;
    }
  });

  function settingsManager(): SettingsManager {
    return SettingsManager.create(projectDir, tempDir);
  }

  it("runs for an official first run without an experimental flag", () => {
    expect(shouldRunFirstTimeSetup(settingsManager())).toBe(true);
  });

  it("honors a custom product state root", () => {
    process.env[ENV_AGENT_DIR] = tempDir;

    expect(shouldRunFirstTimeSetup(settingsManager())).toBe(true);
  });

  it("runs when settings exist but first-run settings remain pending", () => {
    writeFileSync(settingsPath, JSON.stringify({ defaultModel: "mock/model" }), "utf-8");

    expect(shouldRunFirstTimeSetup(settingsManager())).toBe(true);
  });

  it("returns false when first-run setup completed", () => {
    writeFileSync(settingsPath, JSON.stringify({ firstRun: { completedAt: 123 } }), "utf-8");

    expect(shouldRunFirstTimeSetup(settingsManager())).toBe(false);
  });

  it("defers a resumed session and permits explicit replay", () => {
    expect(shouldRunFirstTimeSetup(settingsManager(), "resume")).toBe(false);
    writeFileSync(
      settingsPath,
      JSON.stringify({ firstRun: { completedAt: 123, revision: 1, outcome: "completed" } }),
      "utf-8",
    );

    expect(shouldRunFirstTimeSetup(settingsManager(), "replay")).toBe(true);
  });

  it("makes explicit setup replay a confirmed action, even with a resumed session", () => {
    const manager = SettingsManager.inMemory({
      firstRun: { completedAt: 123, sceneRevision: 1, outcome: "completed" },
    });

    const launch = resolveFirstTimeSetupLaunch({ replaySetup: true, resume: true });
    expect(launch).toBe("replay");
    expect(firstRunStartupAction(manager, launch)).toMatchObject({ kind: "confirm-replay" });
  });

  it("routes malformed first-run state to repair", () => {
    writeFileSync(settingsPath, JSON.stringify({ firstRun: { completedAt: -1 } }), "utf-8");

    expect(shouldRunFirstTimeSetup(settingsManager())).toBe(true);
  });
});

describe("analytics settings", () => {
  it("defaults to disabled", () => {
    const manager = SettingsManager.inMemory();

    expect(manager.getEnableAnalytics()).toBe(false);
  });

  it("persists opt-in without creating an install identifier", () => {
    const manager = SettingsManager.inMemory();

    manager.setEnableAnalytics(true);

    expect(manager.getEnableAnalytics()).toBe(true);
    expect(manager.getGlobalSettings()).not.toHaveProperty("trackingId");
  });

  it("drops a legacy tracking identifier when settings are loaded", () => {
    const storage = new InMemorySettingsStorage();
    storage.withLock("global", () =>
      JSON.stringify({
        enableAnalytics: true,
        trackingId: "6b296080-a497-4cf6-9442-e9e7b929bf03",
      }),
    );
    const manager = SettingsManager.fromStorage(storage);

    expect(manager.getEnableAnalytics()).toBe(true);
    expect(manager.getGlobalSettings()).not.toHaveProperty("trackingId");
  });
});

describe("first-run motion setting", () => {
  it("resolves configured, environment, and no-motion precedence", () => {
    const manager = SettingsManager.inMemory({ ui: { motion: "reduced" } });

    expect(manager.getMotionLevel({})).toBe("reduced");
    expect(manager.getMotionLevel({ SYPI_MOTION: "full" })).toBe("full");
    expect(manager.getMotionLevel({ NO_MOTION: "1", SYPI_MOTION: "full" })).toBe("none");
  });
});

describe("first-run completion settings", () => {
  let tempDir: string;
  let agentDir: string;
  let projectDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-first-run-completion-"));
    agentDir = join(tempDir, "agent");
    projectDir = join(tempDir, "project");
    mkdirSync(agentDir, { recursive: true });
    mkdirSync(projectDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("persists accepted answers in one global settings transaction", async () => {
    const settingsPath = join(agentDir, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ defaultModel: "mock/model" }), "utf8");
    const manager = SettingsManager.create(projectDir, agentDir);

    persistFirstTimeSetup(
      manager,
      { kind: "completed", theme: "dark", shareAnalytics: false },
      () => 123,
    );
    await manager.flush();

    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      defaultModel: "mock/model",
      theme: "dark",
      enableAnalytics: false,
      firstRun: {
        completedAt: 123,
        sceneRevision: 1,
        outcome: "completed",
        answers: { theme: "dark", shareAnalytics: false },
      },
    });
    expect(manager.getFirstRunCompletion()).toEqual({
      completedAt: 123,
      sceneRevision: 1,
      outcome: "completed",
      answers: { theme: "dark", shareAnalytics: false },
    });
  });

  it("persists selected extension sources in global packages", async () => {
    const manager = SettingsManager.inMemory({
      packages: [{ source: "npm:@synthryn/sypi-notes@1.0.0" }],
    });

    persistFirstTimeSetup(
      manager,
      {
        kind: "completed",
        theme: "dark",
        shareAnalytics: false,
        extensionSources: ["npm:@synthryn/sypi-notes@1.0.0", "npm:@synthryn/sypi-calendar@1.0.0"],
      },
      () => 123,
    );
    await manager.flush();

    expect(manager.getGlobalSettings().packages).toEqual([
      { source: "npm:@synthryn/sypi-notes@1.0.0" },
      "npm:@synthryn/sypi-calendar@1.0.0",
    ]);
  });

  it("starts pending with scoped profile defaults and no settings artifact", () => {
    const profileDir = join(agentDir, "profiles");
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(
      join(profileDir, "trusted.json"),
      JSON.stringify({
        settings: { theme: "light", enableAnalytics: true },
        sibling: { secret: true },
      }),
      "utf8",
    );
    const manager = SettingsManager.create(projectDir, agentDir, {
      projectTrusted: false,
      scopedSettingsReader: createScopedSettingsReader({
        cwd: projectDir,
        agentDir,
        projectTrusted: false,
      }),
    });

    expect(manager.getFirstRunCompletion()).toBeUndefined();
    expect(manager.getFirstRunState()).toEqual({
      status: "pending",
      defaults: { theme: "light", shareAnalytics: false },
    });
    expect(existsSync(join(agentDir, "settings.json"))).toBe(false);
  });

  it("rejects an invalid completion timestamp without writing", () => {
    const manager = SettingsManager.create(projectDir, agentDir);

    expect(() => manager.completeFirstRun("dark", false, -1)).toThrow("timestamp");
    expect(existsSync(join(agentDir, "settings.json"))).toBe(false);
  });

  it("records a confirmed skip without changing other defaults", async () => {
    const settingsPath = join(agentDir, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ defaultModel: "mock/model" }), "utf8");
    const manager = SettingsManager.create(projectDir, agentDir);

    persistFirstTimeSetup(manager, { kind: "skipped" }, () => 321);
    await manager.flush();

    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      defaultModel: "mock/model",
      firstRun: { completedAt: 321, sceneRevision: 1, outcome: "skipped" },
    });
  });

  it("repairs an invalid persisted completion without dropping valid settings", async () => {
    const settingsPath = join(agentDir, "settings.json");
    writeFileSync(
      settingsPath,
      JSON.stringify({ defaultModel: "mock/model", firstRun: { completedAt: -1 } }),
      "utf8",
    );
    const manager = SettingsManager.create(projectDir, agentDir);

    expect(manager.getFirstRunCompletion()).toBeUndefined();
    expect(manager.getFirstRunState()).toMatchObject({ status: "repair" });
    expect(() => manager.completeFirstRun("dark", false, 123)).toThrow(
      "repair malformed first-run completion",
    );
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      defaultModel: "mock/model",
      firstRun: { completedAt: -1 },
    });

    await manager.repairFirstRun({}, "dark", false, 123);
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      defaultModel: "mock/model",
      theme: "dark",
      enableAnalytics: false,
      firstRun: {
        completedAt: 123,
        sceneRevision: 1,
        outcome: "completed",
        answers: { theme: "dark", shareAnalytics: false },
      },
    });
  });

  it("requires explicit repair for fresh malformed settings", async () => {
    const settingsPath = join(agentDir, "settings.json");
    const malformed = '{ "defaultModel": "mock/model"';
    writeFileSync(settingsPath, malformed, "utf8");
    const manager = SettingsManager.create(projectDir, agentDir);

    expect(manager.getFirstRunState()).toMatchObject({ status: "repair" });
    expect(() => manager.completeFirstRun("dark", false, 123)).toThrow(
      "repair malformed global settings",
    );
    await manager.flush();
    expect(readFileSync(settingsPath, "utf8")).toBe(malformed);

    await manager.repairFirstRun({ defaultModel: "mock/model" }, "dark", false, 123);
    expect(manager.getFirstRunState()).toEqual({
      status: "complete",
      completion: {
        completedAt: 123,
        sceneRevision: 1,
        outcome: "completed",
        answers: { theme: "dark", shareAnalytics: false },
      },
    });
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({
      defaultModel: "mock/model",
      theme: "dark",
      enableAnalytics: false,
      firstRun: {
        completedAt: 123,
        sceneRevision: 1,
        outcome: "completed",
        answers: { theme: "dark", shareAnalytics: false },
      },
    });
  });

  it("requires repair after a warm completion cache sees malformed settings", async () => {
    const settingsPath = join(agentDir, "settings.json");
    writeFileSync(settingsPath, JSON.stringify({ firstRun: { completedAt: 100 } }), "utf8");
    const manager = SettingsManager.create(projectDir, agentDir);
    expect(manager.getFirstRunState()).toEqual({
      status: "complete",
      completion: { completedAt: 100 },
    });

    const malformed = "{ malformed";
    writeFileSync(settingsPath, malformed, "utf8");
    await manager.reload();

    expect(manager.getFirstRunCompletion()).toBeUndefined();
    expect(manager.getFirstRunState()).toMatchObject({ status: "repair" });
    expect(() => manager.completeFirstRun("light", false, 200)).toThrow(
      "repair malformed global settings",
    );
    expect(readFileSync(settingsPath, "utf8")).toBe(malformed);
  });

  it("refuses repair when settings changed after malformed state was observed", async () => {
    const settingsPath = join(agentDir, "settings.json");
    writeFileSync(settingsPath, "{ malformed", "utf8");
    const manager = SettingsManager.create(projectDir, agentDir);
    writeFileSync(settingsPath, JSON.stringify({ theme: "external" }), "utf8");

    await expect(manager.repairFirstRun({}, "dark", false, 123)).rejects.toThrow(
      "settings changed; reload before repair",
    );
    expect(JSON.parse(readFileSync(settingsPath, "utf8"))).toEqual({ theme: "external" });
  });

  it("refuses repair when a malformed receipt changes after it was observed", async () => {
    const settingsPath = join(agentDir, "settings.json");
    const observed = JSON.stringify({
      defaultModel: "mock/model",
      firstRun: { completedAt: -1 },
    });
    const changed = JSON.stringify({
      defaultModel: "mock/model",
      firstRun: { completedAt: -2 },
    });
    writeFileSync(settingsPath, observed, "utf8");
    const manager = SettingsManager.create(projectDir, agentDir);
    writeFileSync(settingsPath, changed, "utf8");

    await expect(manager.repairFirstRun({}, "dark", false, 123)).rejects.toThrow(
      "settings changed; reload before repair",
    );
    expect(readFileSync(settingsPath, "utf8")).toBe(changed);
  });
});

describe("first-run startup bootstrap", () => {
  let tempDir: string;
  let agentDir: string;
  let projectDir: string;

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "sypi-first-run-bootstrap-"));
    agentDir = join(tempDir, "agent");
    projectDir = join(tempDir, "project");
    mkdirSync(projectDir, { recursive: true });
  });

  afterEach(() => {
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("seeds profile and theme before clean-state onboarding without fixture setup", () => {
    const bootstrap = bootstrapStartupSettings(projectDir, agentDir);

    expect(bootstrap.profileName).toBe(DEFAULT_STARTER_PROFILE);
    expect(JSON.parse(readFileSync(join(agentDir, "state.json"), "utf8"))).toEqual({
      activeProfile: "trusted",
    });
    expect(readdirSync(join(agentDir, "profiles")).toSorted()).toEqual([
      "cautious.json",
      "focused.json",
      "locked.json",
      "trusted.json",
    ]);
    expect(JSON.parse(readFileSync(join(agentDir, "profiles", "trusted.json"), "utf8"))).toEqual({
      description:
        "broad personal access: shell, edits, network, and git history changes; unfamiliar actions ask",
      permissions: "trusted",
    });
    expect(bootstrap.settingsManager.getFirstRunState()).toEqual({
      status: "pending",
      defaults: { shareAnalytics: false },
    });
    expect(resolveStartupTheme(bootstrap.settingsManager, "dark")).toBe("synthryn");
    expect(shouldRunFirstTimeSetup(bootstrap.settingsManager)).toBe(true);
  });

  it("keeps an existing selected profile without replacing it", () => {
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    writeFileSync(
      join(agentDir, "profiles", "work.json"),
      JSON.stringify({ settings: { theme: "light" } }),
      "utf8",
    );
    writeFileSync(join(agentDir, "state.json"), JSON.stringify({ activeProfile: "work" }), "utf8");

    const bootstrap = bootstrapStartupSettings(projectDir, agentDir);

    expect(bootstrap.profileName).toBe("work");
    expect(bootstrap.settingsManager.getFirstRunState()).toEqual({
      status: "pending",
      defaults: { theme: "light", shareAnalytics: false },
    });
    expect(resolveStartupTheme(bootstrap.settingsManager, "dark")).toBe("synthryn");
    expect(resolveStartupChoiceTheme(bootstrap.settingsManager, "dark")).toBe("synthryn");
    expect(readdirSync(join(agentDir, "profiles")).toSorted()).toEqual([
      "cautious.json",
      "focused.json",
      "locked.json",
      "trusted.json",
      "work.json",
    ]);
    expect(JSON.parse(readFileSync(join(agentDir, "profiles", "work.json"), "utf8"))).toEqual({
      settings: { theme: "light" },
    });
  });

  it("selects a bundled profile before startup settings resolve", () => {
    const bootstrap = bootstrapStartupSettings(projectDir, agentDir, { profileName: "cautious" });

    expect(bootstrap.profileName).toBe("cautious");
    expect(JSON.parse(readFileSync(join(agentDir, "state.json"), "utf8"))).toEqual({
      activeProfile: "cautious",
    });
  });

  it("selects a saved profile without replacing its custom settings", () => {
    const profileDirectory = join(agentDir, "profiles");
    mkdirSync(profileDirectory, { recursive: true });
    const path = join(profileDirectory, "focused.json");
    writeFileSync(path, JSON.stringify({ settings: { theme: "light" } }), "utf8");

    const bootstrap = bootstrapStartupSettings(projectDir, agentDir, { profileName: "focused" });

    expect(bootstrap.profileName).toBe("focused");
    expect(resolveStartupTheme(bootstrap.settingsManager, "dark")).toBe("synthryn");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ settings: { theme: "light" } });
  });

  it("rejects a launch profile that does not exist", () => {
    expect(() =>
      bootstrapStartupSettings(projectDir, agentDir, { profileName: "missing" }),
    ).toThrow(/profile "missing" does not exist/u);
  });

  it("seeds distinct launch profiles and honors the selected one", () => {
    bootstrapStartupSettings(projectDir, agentDir);
    const profileDirectory = join(agentDir, "profiles");
    const profiles = Object.fromEntries(
      readdirSync(profileDirectory)
        .filter((entry) => entry.endsWith(".json"))
        .map((entry) => [
          entry.slice(0, -".json".length),
          JSON.parse(readFileSync(join(profileDirectory, entry), "utf8")),
        ]),
    ) as Record<string, Record<string, unknown>>;

    expect(Object.keys(profiles).toSorted()).toEqual(["cautious", "focused", "locked", "trusted"]);
    const descriptions = Object.values(profiles).map((profile) => profile["description"]);
    expect(new Set(descriptions).size).toBe(4);
    for (const profile of Object.values(profiles)) expect(Object.keys(profile).length).toBe(2);
    expect(profiles["trusted"]?.["permissions"]).toBe("trusted");
    expect(profiles["focused"]?.["permissions"]).toBe("focused");
    expect(profiles["cautious"]?.["permissions"]).toBe("cautious");
    expect(profiles["locked"]?.["permissions"]).toBe("locked");

    writeFileSync(
      join(agentDir, "state.json"),
      JSON.stringify({ activeProfile: "cautious" }),
      "utf8",
    );
    expect(bootstrapStartupSettings(projectDir, agentDir).profileName).toBe("cautious");
  });

  it("exposes the four deterministic bundled starter profile stances", () => {
    expect(BUNDLED_STARTER_PROFILE_NAMES).toEqual(["trusted", "focused", "cautious", "locked"]);
    expect(DEFAULT_STARTER_PROFILE).toBe("trusted");
    expect(Object.keys(BUNDLED_STARTER_PROFILES)).toEqual(BUNDLED_STARTER_PROFILE_NAMES);
    const displayNames = {
      trusted: "Personal",
      focused: "Work",
      cautious: "Research",
      locked: "Locked down",
    } as const;

    for (const name of BUNDLED_STARTER_PROFILE_NAMES) {
      const profile = BUNDLED_STARTER_PROFILES[name];
      expect(profile.name).toBe(name);
      expect(profile.displayName).toBe(displayNames[name]);
      expect(profile.permissions).toBe(name);
      expect(
        `${JSON.stringify({ description: profile.description, permissions: profile.permissions })}\n`,
      ).toBe(profile.source);
    }
  });

  it("seeds the contract idempotently without replacing an edited profile", () => {
    const profileDirectory = join(agentDir, "profiles");
    mkdirSync(profileDirectory, { recursive: true });
    const editedPath = join(profileDirectory, "focused.json");
    const editedSource = '{"description":"my focused profile","permissions":"focused"}\n';
    writeFileSync(editedPath, editedSource, "utf8");

    expect(seedStartupProfiles(agentDir)).toEqual([]);
    expect(seedStartupProfiles(agentDir)).toEqual([]);
    expect(readFileSync(editedPath, "utf8")).toBe(editedSource);
    for (const name of BUNDLED_STARTER_PROFILE_NAMES) {
      const path = join(profileDirectory, `${name}.json`);
      const expected = name === "focused" ? editedSource : BUNDLED_STARTER_PROFILES[name].source;
      expect(readFileSync(path, "utf8")).toBe(expected);
    }
  });

  it("does not overwrite unreadable profile selection during startup", () => {
    mkdirSync(join(agentDir, "profiles"), { recursive: true });
    writeFileSync(
      join(agentDir, "profiles", "work.json"),
      JSON.stringify({ settings: { theme: "light" } }),
      "utf8",
    );
    const statePath = join(agentDir, "state.json");
    writeFileSync(statePath, JSON.stringify({ activeProfile: "work" }), "utf8");
    expect(bootstrapStartupSettings(projectDir, agentDir).profileName).toBe("work");
    writeFileSync(statePath, "{ truncated", "utf8");

    const bootstrap = bootstrapStartupSettings(projectDir, agentDir);

    expect(bootstrap.profileName).toBe("work");
    expect(bootstrap.profileStateWarning).toMatchObject({ kind: "malformed", path: statePath });
    expect(bootstrap.profileStateWarning?.message).toContain(`recovery: repair ${statePath}`);
    expect(readFileSync(statePath, "utf8")).toBe("{ truncated");
  });
});

describe("first-time setup analytics default", () => {
  const CONFIRM = "\n";
  const DOWN = "j";

  beforeAll(() => {
    initTheme("dark");
  });

  beforeEach(() => {
    setKeybindings(new KeybindingsManager());
  });

  it("selects anonymous diagnostics first and keeps local diagnostics last", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    component.handleInput(CONFIRM);
    component.handleInput(CONFIRM);
    const lines = component.render(80).map(plain);
    const shareIndex = lines.findIndex((line) => line.includes("share anonymous diagnostics"));
    const localIndex = lines.findIndex((line) => line.includes("keep diagnostics local"));

    expect(shareIndex).toBeGreaterThan(-1);
    expect(lines[shareIndex]?.trimStart()).toBe("> share anonymous diagnostics");
    expect(localIndex).toBeGreaterThan(shareIndex);
    expect(lines[localIndex]?.trimStart()).toBe("keep diagnostics local");
  });

  it("enables analytics when the user confirms through every step", () => {
    const result = runSetup([CONFIRM, CONFIRM, CONFIRM]);

    expect(result).toMatchObject({ kind: "completed", shareAnalytics: true });
  });

  it("keeps analytics local after the user moves to the bottom option", () => {
    const result = runSetup([CONFIRM, CONFIRM, DOWN, CONFIRM]);

    expect(result).toMatchObject({ kind: "completed", shareAnalytics: false });
  });

  it("keeps persistence off until the selected opt-in is confirmed", () => {
    const manager = SettingsManager.inMemory();
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: (result) => persistFirstTimeSetup(manager, result, () => 123),
      onCancel: () => undefined,
    });

    component.handleInput(CONFIRM);
    component.handleInput(CONFIRM);
    expect(manager.getEnableAnalytics()).toBe(false);
    expect(manager.getFirstRunCompletion()).toBeUndefined();

    component.handleInput(CONFIRM);
    expect(manager.getEnableAnalytics()).toBe(true);
    expect(manager.getFirstRunCompletion()).toMatchObject({
      outcome: "completed",
      answers: { shareAnalytics: true },
    });
  });

  it("requires confirmation before skip and can leave setup pending", () => {
    let canceled = false;
    let submitted: FirstTimeSetupResult | undefined;
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: (result) => {
        submitted = result;
      },
      onCancel: () => {
        canceled = true;
      },
    });

    component.handleInput("q");
    component.handleInput(DOWN);
    component.handleInput(CONFIRM);
    expect(submitted).toEqual({ kind: "skipped" });
    expect(canceled).toBe(false);

    const leave = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => {
        canceled = true;
      },
    });
    leave.handleInput("\x1b");
    leave.handleInput(DOWN);
    leave.handleInput(DOWN);
    leave.handleInput(CONFIRM);
    expect(canceled).toBe(true);
  });

  it("aligns the exit menu highlight with the option enter activates", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    component.handleInput(CONFIRM);
    component.handleInput(DOWN);
    component.handleInput("q");

    const exitLines = component.render(80).map(plain);
    const highlighted = exitLines.find((line) => line.trimStart().startsWith("> "));
    expect(highlighted).toContain("resume setup");

    component.handleInput(CONFIRM);
    const resumed = component.render(80).map(plain);
    expect(resumed.join("\n")).toContain("theme");
    expect(resumed.find((line) => line.trimStart().startsWith("> "))).toContain("Dracula");
  });

  it("gives exit options identical pointer and keyboard outcomes", () => {
    for (const [option, expected] of [
      [1, { result: { kind: "skipped" }, cancelled: false }],
      [2, { result: undefined, cancelled: true }],
    ] as const) {
      let keyboard: FirstTimeSetupResult | undefined;
      let keyboardCancelled = false;
      const keyboardSetup = new FirstTimeSetupComponent({
        detectedTheme: "dark",
        motionLevel: "none",
        onThemePreview: () => undefined,
        onSubmit: (result) => {
          keyboard = result;
        },
        onCancel: () => {
          keyboardCancelled = true;
        },
      });
      keyboardSetup.handleInput("\x1b");
      for (let index = 0; index < option; index += 1) keyboardSetup.handleInput(DOWN);
      keyboardSetup.handleInput(CONFIRM);

      let pointer: FirstTimeSetupResult | undefined;
      let pointerCancelled = false;
      const pointerSetup = new FirstTimeSetupComponent({
        detectedTheme: "dark",
        motionLevel: "none",
        onThemePreview: () => undefined,
        onSubmit: (result) => {
          pointer = result;
        },
        onCancel: () => {
          pointerCancelled = true;
        },
      });
      pointerSetup.handleInput("\x1b");
      const rendered = pointerSetup.render(80);
      const label = option === 1 ? "skip future setup" : "leave setup pending";
      const row = rendered.findIndex((line) => plain(line).includes(label));
      if (row < 0) throw new Error(`exit option row missing: ${label}`);
      pointerSetup.inputLayer.handleInput({
        type: "pointer",
        action: "press",
        button: 0,
        column: 1,
        row,
        rawButton: 0,
        data: "",
      });

      expect(pointer).toEqual(keyboard);
      expect(pointerCancelled).toBe(keyboardCancelled);
      expect(pointer).toEqual(expected.result);
      expect(pointerCancelled).toBe(expected.cancelled);
    }
  });

  it("supports hover and clamped trackpad navigation throughout setup choices", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    component.handleInput(CONFIRM);
    const regions: RenderedRegion[] = [];
    const context: RenderContext = {
      publish: (region) => regions.push(region),
      offset: () => context,
    };
    component.render(80, context);
    const firstTheme = regions.find((region) => region.id === "setup-option-0");
    expect(component.inputLayer.pointerPolicy).toBe("full");
    expect(firstTheme).toBeDefined();
    expect(firstTheme?.activateOnRelease).toBe(true);

    firstTheme?.handlePointer({ kind: "hover", column: 0, row: 0 });
    firstTheme?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: -1 });
    expect(
      component
        .render(80)
        .map(plain)
        .find((line) => line.includes("> ")),
    ).toContain("Synthryn");
    firstTheme?.handlePointer({ kind: "scroll", column: 0, row: 0, delta: 1 });
    expect(
      component
        .render(80)
        .map(plain)
        .find((line) => line.includes("> ")),
    ).toContain("Dracula");
    firstTheme?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    expect(plain(component.render(80).join("\n"))).toContain("sypi");
  });

  it("uses escape to move backward through onboarding steps", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      providerRoute: {
        catalog: async () => ({ providers: [] }),
        authorize: async () => undefined,
      },
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    component.handleInput(CONFIRM);
    component.handleInput(CONFIRM);
    component.handleInput(ESC);
    expect(plain(component.render(80).join("\n"))).toContain("choose the palette");

    component.handleInput(CONFIRM);
    component.handleInput(CONFIRM);
    component.handleInput(ESC);
    expect(plain(component.render(80).join("\n"))).toContain("optional and off by default");
    component.dispose();
  });

  it("renders every first-run scene within twenty columns", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    const assertNarrow = () => {
      for (const line of component.render(20)) expect(visibleWidth(line)).toBeLessThanOrEqual(20);
    };

    assertNarrow();
    component.handleInput(CONFIRM);
    assertNarrow();
    component.handleInput(CONFIRM);
    assertNarrow();
    component.handleInput("\x1b");
    assertNarrow();
  });

  it("keeps the intro to the brand line before teaching setup routes", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      providerRoute: {
        catalog: async () => ({ providers: [] }),
        authorize: async () => undefined,
      },
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    const intro = component.render(80).join("\n");
    expect(plain(intro)).toContain("sypi");
    expect(plain(intro)).toContain("----");
    expect(plain(intro)).not.toContain("welcome to");
    expect(plain(intro)).not.toContain("edit choices");
    expect(plain(intro)).not.toContain("type $<skill>");
    component.handleInput(CONFIRM);
    expect(component.render(80).join("\n")).toContain("choose the palette");
    component.handleInput(CONFIRM);
    expect(component.render(80).join("\n")).toContain("optional and off by default");
    component.handleInput(CONFIRM);
    expect(component.render(80).join("\n")).toContain("model access");
  });

  it("keeps the onboarding mark compact", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    const rendered = component.render(80).map(plain);

    expect(rendered.filter((line) => line.trim() !== "").length).toBeGreaterThan(2);
    expect(rendered.join("\n")).toContain("sypi");
    expect(rendered.join("\n")).toMatch(/[█▀▄]/u);
    component.dispose();
  });

  it("keeps each onboarding gem row centered on its canvas", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    const gemRows = component
      .render(80)
      .map(plain)
      .filter((line) => /[█▀▄%+#.]/u.test(line));

    expect(gemRows.length).toBeGreaterThan(8);
    for (const line of gemRows) {
      const left = line.search(/\S/u);
      const right = line.search(/\s+$/u);
      const end = right === -1 ? line.length : right;
      expect(Math.abs((left + end - 1) / 2 - 39.5)).toBeLessThanOrEqual(1.5);
    }
    component.dispose();
  });

  it("lets the user opt into extensions after the core setup choices", () => {
    let result: FirstTimeSetupResult | undefined;
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      extensions: [
        {
          name: "calendar",
          summary: "calendar tools",
          source: "npm:@synthryn/sypi-calendar@1.0.0",
          requirements: ["api-key: Calendar API key"],
        },
        {
          name: "notes",
          summary: "note tools",
          source: "npm:@synthryn/sypi-notes@1.0.0",
          requirements: [],
        },
      ],
      onThemePreview: () => undefined,
      onSubmit: (submitted) => {
        result = submitted;
      },
      onCancel: () => undefined,
    });

    component.handleInput("\n");
    component.handleInput("\n");
    component.handleInput("\n");
    const extensionLines = component.render(80).map(plain);
    expect(extensionLines.join("\n")).toContain("setup · official extensions");
    expect(extensionLines.join("\n")).toContain("Calendar API key");
    expect(extensionLines.find((line) => line.includes("setup · official extensions"))).toBe(
      "setup · official extensions",
    );

    component.handleInput(" ");
    component.handleInput("\n");

    expect(result).toMatchObject({
      kind: "completed",
      extensionSources: ["npm:@synthryn/sypi-calendar@1.0.0"],
    });
    component.dispose();
  });

  it("settles signature motion immediately for reduced and none", () => {
    for (const motionLevel of ["reduced", "none"] as const) {
      let scheduled = 0;
      const component = new FirstTimeSetupComponent({
        detectedTheme: "dark",
        motionLevel,
        schedule: () => {
          scheduled += 1;
          return () => undefined;
        },
        onThemePreview: () => undefined,
        onSubmit: () => undefined,
        onCancel: () => undefined,
      });
      expect(plain(component.render(20).join("\n"))).toContain("sypi");
      expect(scheduled).toBe(0);
    }
  });

  it("stops full signature motion on input and after disposal", () => {
    let stopped = 0;
    let renderRequests = 0;
    const clock = { now: 0 };
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "full",
      now: () => clock.now,
      schedule: (_periodMs, _callback) => () => {
        stopped += 1;
      },
      onThemePreview: () => undefined,
      onRequestRender: () => {
        renderRequests += 1;
      },
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    const rendered = () => component.render(20).join("\n");
    const first = rendered();
    clock.now = ONBOARDING_MOTION.periodMs * 2;
    const next = rendered();
    expect(plain(first)).toContain("s");
    expect(next).not.toBe(first);
    component.handleInput("x");
    const settled = rendered();
    expect(plain(settled)).toContain("sypi");
    expect(settled).not.toBe(next);
    expect(stopped).toBe(1);
    expect(renderRequests).toBe(1);
    component.dispose();
    expect(stopped).toBe(1);
  });

  it("settles the intro at its declared duration without delaying keyboard input", () => {
    const clock = { now: 0 };
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "full",
      now: () => clock.now,
      schedule: () => () => undefined,
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    const first = component.render(80).join("\n");
    clock.now = ONBOARDING_MOTION.periodMs * 2;
    const next = component.render(80).join("\n");
    const durationMs = ONBOARDING_MOTION.durationMs;
    if (typeof durationMs !== "number")
      throw new Error("onboarding motion must have a finite duration");
    clock.now = durationMs;
    const revealed = component.render(80).join("\n");
    clock.now += ONBOARDING_MOTION.periodMs;
    const later = component.render(80).join("\n");

    expect(next).not.toBe(first);
    expect(plain(revealed).toLowerCase()).toContain("sypi");
    expect(later).toBe(revealed);
    component.dispose();
  });

  it("gives each choice scene one short orientation cue", () => {
    const clock = { now: 0 };
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "full",
      now: () => clock.now,
      schedule: () => () => undefined,
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    component.handleInput(CONFIRM);
    const first = component.render(80).join("\n");
    clock.now = 240;
    const settled = component.render(80).join("\n");
    clock.now += 80;
    const later = component.render(80).join("\n");

    expect(settled).not.toBe(first);
    expect(later).toBe(settled);
    expect(plain(first)).toContain("setup · theme");
    component.dispose();
  });

  it("stops the intro timer at the finite reveal", () => {
    const clock = { now: 0 };
    let tick: (() => void) | undefined;
    let renders = 0;
    let stopped = 0;
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "full",
      now: () => clock.now,
      schedule: (_periodMs, callback) => {
        tick = callback;
        return () => {
          stopped += 1;
        };
      },
      onRequestRender: () => {
        renders += 1;
      },
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    const beforeReveal = component.render(80).join("\n");
    clock.now = ONBOARDING_MOTION.periodMs * 2;
    tick?.();
    clock.now += ONBOARDING_MOTION.periodMs;
    tick?.();
    const moving = component.render(80).join("\n");
    const durationMs = ONBOARDING_MOTION.durationMs;
    if (typeof durationMs !== "number")
      throw new Error("onboarding motion must have a finite duration");
    clock.now = durationMs;
    tick?.();
    const settled = component.render(80).join("\n");

    expect(renders).toBe(3);
    expect(moving).not.toBe(beforeReveal);
    expect(settled).not.toBe(moving);
    expect(stopped).toBe(1);
    clock.now += ONBOARDING_MOTION.periodMs;
    expect(component.render(80).join("\n")).toBe(settled);
    component.dispose();
    tick?.();
    expect(renders).toBe(3);
  });

  it("repaints a mounted fullscreen setup through its finite reveal", async () => {
    initTheme("dark");
    const clock = { now: 0 };
    let tick: (() => void) | undefined;
    let stopped = 0;
    const terminal = new VirtualTerminal(80, 24);
    const tui = new TUI(terminal);
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "full",
      now: () => clock.now,
      viewportRows: () => terminal.rows,
      schedule: (_periodMs, callback) => {
        tick = callback;
        return () => {
          stopped += 1;
        };
      },
      onThemePreview: () => undefined,
      onRequestRender: () => tui.requestRender(),
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    const overlay = tui.showOverlay(component, { fullscreen: true, pointerPolicy: "full" });

    tui.start();
    await terminal.waitForRender();
    const directFirst = component.render(80).join("\n");

    clock.now = ONBOARDING_MOTION.periodMs * 2;
    tick?.();
    await tui.waitForRenderForTest();
    await terminal.flush();
    const directMoving = component.render(80).join("\n");

    const durationMs = ONBOARDING_MOTION.durationMs;
    if (typeof durationMs !== "number")
      throw new Error("onboarding motion must have a finite duration");
    clock.now = durationMs;
    tick?.();
    await tui.waitForRenderForTest();
    await terminal.flush();
    const directSettled = component.render(80).join("\n");

    expect(directMoving).not.toBe(directFirst);
    expect(directSettled).not.toBe(directMoving);
    clock.now += ONBOARDING_MOTION.periodMs;
    expect(component.render(80).join("\n")).toBe(directSettled);
    component.handleInput("x");
    await tui.waitForRenderForTest();
    await terminal.flush();
    expect(stopped).toBe(1);
    component.dispose();
    overlay.hide();
    tui.stop();
    expect(stopped).toBe(1);
  });

  it("stops the production timer after the finite reveal", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    let renderRequests = 0;
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "full",
      onThemePreview: () => undefined,
      onRequestRender: () => {
        renderRequests += 1;
      },
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });

    try {
      const first = component.render(80).join("\n");

      const durationMs = ONBOARDING_MOTION.durationMs;
      if (typeof durationMs !== "number")
        throw new Error("onboarding motion must have a finite duration");
      await vi.advanceTimersByTimeAsync(durationMs);
      const settled = component.render(80).join("\n");
      const requestsAtFinish = renderRequests;

      await vi.advanceTimersByTimeAsync(80);
      const later = component.render(80).join("\n");

      expect(renderRequests).toBeGreaterThan(0);
      expect(settled).not.toBe(first);
      expect(later).toBe(settled);
      expect(renderRequests).toBe(requestsAtFinish);
    } finally {
      component.dispose();
      vi.useRealTimers();
    }
  });

  it("centers choice titles, details, and options at wide and narrow widths", () => {
    const component = new FirstTimeSetupComponent({
      detectedTheme: "dark",
      motionLevel: "none",
      onThemePreview: () => undefined,
      onSubmit: () => undefined,
      onCancel: () => undefined,
    });
    component.handleInput(CONFIRM);

    const wideOption = component
      .render(80)
      .map(plain)
      .find((line) => line.includes("> Synthryn (default)"));
    const narrowOption = component
      .render(20)
      .map(plain)
      .find((line) => line.includes("> Synthryn"));

    expect(wideOption?.startsWith(" ")).toBe(true);
    expect(narrowOption).toBeDefined();
    component.dispose();
  });

  it("centers the complete scene against the injected TUI height", () => {
    const short = createSetupAtRows(24);
    const tall = createSetupAtRows(40);
    const shortLines = short.render(80).map(plain);
    const tallLines = tall.render(80).map(plain);

    expect(shortLines).toHaveLength(24);
    expect(tallLines).toHaveLength(40);
    expect(firstContentLine(tallLines)).toBeGreaterThan(firstContentLine(shortLines));
    short.dispose();
    tall.dispose();
  });

  it("lets first keyboard confirm or pointer press settle and begin together", () => {
    for (const width of [20, 80, 160]) {
      let keyboardStops = 0;
      const keyboard = new FirstTimeSetupComponent({
        detectedTheme: "dark",
        motionLevel: "full",
        now: () => 0,
        schedule: () => () => {
          keyboardStops += 1;
        },
        onThemePreview: () => undefined,
        onSubmit: () => undefined,
        onCancel: () => undefined,
      });
      keyboard.handleInput(CONFIRM);
      expect(keyboard.render(width).map(plain).join("\n")).toContain("theme");
      expect(keyboardStops).toBe(1);

      let pointerStops = 0;
      const pointer = new FirstTimeSetupComponent({
        detectedTheme: "dark",
        motionLevel: "full",
        now: () => 0,
        schedule: () => () => {
          pointerStops += 1;
        },
        onThemePreview: () => undefined,
        onSubmit: () => undefined,
        onCancel: () => undefined,
      });
      pointer.inputLayer.handleInput({
        type: "pointer",
        action: "press",
        button: 0,
        column: 0,
        row: 1,
        rawButton: 0,
        data: "",
      });
      expect(pointer.render(width).map(plain).join("\n")).toContain("theme");
      expect(pointerStops).toBe(1);
    }
  });
});
