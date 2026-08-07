import { type RenderContext, type RenderedRegion, type TUI } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import type { KeybindingsManager } from "../src/core/keybindings.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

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
    updateCheck: true,
    defaultProjectTrust: "ask",
    clearOnShrink: false,
    showTerminalProgress: true,
    warnings: {},
    doubleEscapeAction: "tree",
    enableAnalytics: false,
    retry: {
      enabled: true,
      maxRetries: 3,
      baseDelayMs: 2000,
      providerMaxRetryDelayMs: 60000,
    },
    externalEditorCommand: "nano",
    shell: {},
    codeBlockIndent: "  ",
    thinkingBudgets: {},
    branchSummary: { reserveTokens: 16384, skipPrompt: false },
    compactionTokens: { reserveTokens: 16384, keepRecentTokens: 20000 },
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
    onUpdateCheckChange: noop,
    onDefaultProjectTrustChange: noop,
    onClearOnShrinkChange: noop,
    onShowTerminalProgressChange: noop,
    onWarningsChange: noop,
    onDoubleEscapeActionChange: noop,
    onEnableAnalyticsChange: noop,
    onRetryChange: noop,
    onHttpProxyChange: noop,
    onWebSocketConnectTimeoutMsChange: noop,
    onExternalEditorChange: noop,
    onShellChange: noop,
    onSessionDirChange: noop,
    onCodeBlockIndentChange: noop,
    onThinkingBudgetsChange: noop,
    onBranchSummaryChange: noop,
    onCompactionTokensChange: noop,
    onCancel: noop,
  };
}

function extensionsSeam(overrides: Partial<NonNullable<SettingsConfig["extensions"]>> = {}) {
  const saved: unknown[] = [];
  const notices: string[] = [];
  const seam: NonNullable<SettingsConfig["extensions"]> = {
    installed: [
      { path: "/tmp/first.ts", name: "sypi-first", description: "first test extension" },
      { path: "/tmp/second.ts", name: "sypi-second", description: "" },
    ],
    packages: () => ["npm:one"],
    setPackages: (packages) => saved.push(packages),
    tui: { terminal: { rows: 24 }, requestRender: noop } as unknown as TUI,
    keybindings: { matches: () => false } as unknown as KeybindingsManager,
    externalEditorCommand: "cat",
    onNotice: (message) => notices.push(message),
    ...overrides,
  };
  return { seam, saved, notices };
}

function activate(
  selector: SettingsSelectorComponent,
  regions: RenderedRegion[],
  id: string,
): void {
  regions
    .find((region) => region.id === id)
    ?.handlePointer({ kind: "activate", column: 0, row: 0 });
}

describe("Settings extensions surface", () => {
  beforeEach(() => initTheme("dark"));

  it("shows the installed extension registry and package count", () => {
    const { seam } = extensionsSeam();
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const text = selector.render(80).join("\n");
    expect(text).toContain("installed extensions");
    expect(text).toContain("2 installed");
    expect(text).toContain("extension packages");
    expect(text).toContain("1 package");
  });

  it("lists installed extension names with description and secondary path inside the registry submenu", () => {
    const { seam } = extensionsSeam();
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-installed-extensions");
    const text = selector.render(80).join("\n");
    expect(text).toContain("sypi-first");
    expect(text).toContain("first test extension");
    expect(text).toContain("/tmp/first.ts");
    expect(text).toContain("sypi-second");
    expect(text).toContain("/tmp/second.ts");
  });

  it("falls back to the installed path when no manifest summary is available", () => {
    const { seam } = extensionsSeam({
      installed: [{ path: "/tmp/plain.ts", name: "/tmp/plain.ts", description: "" }],
    });
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-installed-extensions");
    const text = selector.render(80).join("\n");
    expect(text).toContain("/tmp/plain.ts");
    expect(text.split("\n").filter((line) => line.includes("/tmp/plain.ts"))).toHaveLength(1);
  });

  it("persists the package sources document through the host seam", () => {
    const { seam, saved, notices } = extensionsSeam();
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-extension-packages");
    selector.render(80);
    selector.handleInput("\r");
    expect(saved).toEqual([["npm:one"]]);
    expect(notices.some((message) => message.includes("saved"))).toBe(true);
  });

  it("keeps the installed registry harmless when no extensions are loaded", () => {
    const { seam } = extensionsSeam({ installed: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const text = selector.render(80).join("\n");
    expect(text).toContain("0 installed");
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-installed-extensions");
    expect(selector.render(80).join("\n")).toContain("no extensions installed");
  });
});
