import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { getBuiltinSlashCommands } from "../src/core/command-manifest.ts";
import { resolveBuiltinSlashCommandAlias } from "../src/core/slash-commands.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import { settingsCategories } from "../src/modes/interactive/components/settings-catalog.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const widths = [20, 80, 160] as const;
const noop = (): void => {};

function context(regions: RenderedRegion[]): RenderContext {
  const current: RenderContext = {
    publish: (region) => regions.push(region),
    offset: () => current,
  };
  return current;
}

function config(): SettingsConfig {
  return {
    autoCompact: false,
    showImages: false,
    imageWidthCells: 60,
    autoResizeImages: true,
    blockImages: false,
    enableSkillCommands: true,
    steeringMode: "all",
    followUpMode: "all",
    transport: "auto",
    httpIdleTimeoutMs: 30_000,
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    currentTheme: "dark",
    appearance: "system",
    terminalTheme: "dark",
    availableThemes: ["dark", "light"],
    hideThinkingBlock: false,
    showCacheMissNotices: true,
    collapseChangelog: false,
    enableInstallTelemetry: false,
    treeFilterMode: "default",
    showHardwareCursor: false,
    editorPaddingX: 0,
    outputPad: 0,
    autocompleteMaxVisible: 5,
    quietStartup: false,
    defaultProjectTrust: "ask",
    clearOnShrink: false,
    showTerminalProgress: true,
    warnings: {},
  };
}

function callbacks(): SettingsCallbacks {
  return {
    onProfilesOpen: noop,
    onResetOnboarding: noop,
    onAutoCompactChange: noop,
    onShowImagesChange: noop,
    onImageWidthCellsChange: noop,
    onAutoResizeImagesChange: noop,
    onBlockImagesChange: noop,
    onEnableSkillCommandsChange: noop,
    onSteeringModeChange: noop,
    onFollowUpModeChange: noop,
    onTransportChange: noop,
    onHttpIdleTimeoutMsChange: noop,
    onThinkingLevelChange: noop,
    onThemeChange: noop,
    onAppearanceChange: noop,
    onHideThinkingBlockChange: noop,
    onShowCacheMissNoticesChange: noop,
    onCollapseChangelogChange: noop,
    onEnableInstallTelemetryChange: noop,
    onTreeFilterModeChange: noop,
    onShowHardwareCursorChange: noop,
    onEditorPaddingXChange: noop,
    onOutputPadChange: noop,
    onAutocompleteMaxVisibleChange: noop,
    onQuietStartupChange: noop,
    onDefaultProjectTrustChange: noop,
    onClearOnShrinkChange: noop,
    onShowTerminalProgressChange: noop,
    onWarningsChange: noop,
    onCancel: noop,
  };
}

function modelConfig(): Pick<SettingsConfig, "models"> {
  const models = [{ provider: "unit", id: "small", label: "Unit small" }];
  return {
    models: {
      source: {
        snapshot: () => models,
        refresh: async () => ({ models }),
      },
      active: { provider: "unit", id: "small" },
      select: async () => {},
    },
  };
}

describe("Settings consolidation", () => {
  beforeEach(() => initTheme("dark"));

  it("keeps customization aliases out of autocomplete and routes their bare forms into Settings", () => {
    const commands = getBuiltinSlashCommands().map((command) => command.name);
    expect(commands).toContain("settings");
    for (const name of ["config", "profile", "theme", "presentation", "provider"]) {
      expect(commands).not.toContain(name);
    }
    expect(resolveBuiltinSlashCommandAlias("/config")).toBe("/settings");
    expect(resolveBuiltinSlashCommandAlias("/profile")).toBe("/settings profiles");
    expect(resolveBuiltinSlashCommandAlias("/theme")).toBe("/settings appearance/theme");
    expect(resolveBuiltinSlashCommandAlias("/presentation")).toBe(
      "/settings appearance/presentation",
    );
    expect(resolveBuiltinSlashCommandAlias("/provider")).toBe("/settings models");
    expect(resolveBuiltinSlashCommandAlias("/profile work")).toBe("/profile work");
  });

  it.each(widths)(
    "keeps global model controls keyboard/pointer equivalent at %i columns",
    (width) => {
      const keyboard = new SettingsSelectorComponent(
        { ...config(), ...modelConfig(), settingsDeepLink: "models" },
        callbacks(),
      );
      keyboard.handleInput("\r");
      const keyboardLines = keyboard.render(width);
      expect(keyboardLines.join("\n")).toContain("Unit small");
      expect(keyboardLines.every((line) => visibleWidth(line) <= width)).toBe(true);

      const pointer = new SettingsSelectorComponent({ ...config(), ...modelConfig() }, callbacks());
      const categories: RenderedRegion[] = [];
      pointer.render(width, context(categories));
      const modelsIndex = settingsCategories().indexOf("models");
      categories
        .find((region) => region.id === `select-item-${modelsIndex}`)
        ?.handlePointer({
          kind: "activate",
          column: 0,
          row: 0,
        });
      const settings: RenderedRegion[] = [];
      pointer.render(width, context(settings));
      settings
        .find((region) => region.id === "settings-item-models")
        ?.handlePointer({
          kind: "activate",
          column: 0,
          row: 0,
        });
      const pointerLines = pointer.render(width);
      expect(pointerLines.join("\n")).toContain("Unit small");
      expect(pointerLines.every((line) => visibleWidth(line) <= width)).toBe(true);
    },
  );

  it.each(widths)(
    "keeps profiles a first-class tab with keyboard and pointer return paths at %i columns",
    (width) => {
      const agentDir = mkdtempSync(join(tmpdir(), "sypi-settings-consolidation-"));
      mkdirSync(join(agentDir, "profiles"));
      const profiles = {
        agentDir,
        activeProfile: () => "personal",
        onUse: noop,
        onNotice: noop,
      };
      try {
        const keyboard = new SettingsSelectorComponent({ ...config(), profiles }, callbacks());
        keyboard.handleInput("\r");
        expect(keyboard.render(width).join("\n")).toContain("profiles");
        keyboard.handleInput("\u001b");
        const keyboardReturn = keyboard.render(width);
        expect(keyboardReturn.join("\n")).toContain(
          width < 56 ? "Appearance" : "settings · Profiles",
        );
        expect(keyboardReturn.every((line) => visibleWidth(line) <= width)).toBe(true);

        const pointer = new SettingsSelectorComponent({ ...config(), profiles }, callbacks());
        const categories: RenderedRegion[] = [];
        pointer.render(width, context(categories));
        categories
          .find((region) => region.id === "select-item-0")
          ?.handlePointer({
            kind: "activate",
            column: 0,
            row: 0,
          });
        expect(pointer.render(width).join("\n")).toContain("profiles");
        pointer.handleInput("\u001b");
        const pointerReturn = pointer.render(width);
        expect(pointerReturn.join("\n")).toContain(
          width < 56 ? "Appearance" : "settings · Profiles",
        );
        expect(pointerReturn.every((line) => visibleWidth(line) <= width)).toBe(true);
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    },
  );
});
