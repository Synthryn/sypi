import { type RenderContext, type RenderedRegion, type TUI } from "@synthryn/sypi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import type { KeybindingsManager } from "../src/core/keybindings.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import { settingsCategoryLabel } from "../src/modes/interactive/components/settings-catalog.ts";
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
    toolExecutionMode: "parallel",
    workingIndicator: "derived",
    showWorkingStatus: true,
    transport: "auto",
    httpIdleTimeoutMs: 30_000,
    thinkingLevel: "off",
    availableThinkingLevels: ["off"],
    currentTheme: "dark",
    appearance: "dark",
    terminalTheme: "dark",
    availableThemes: ["dark"],
    hideThinkingBlock: false,
    toolOutputExpanded: false,
    showCacheMissNotices: true,
    collapseChangelog: false,
    enableInstallTelemetry: false,
    enableTelemetry: false,
    treeFilterMode: "default",
    showHardwareCursor: false,
    editorPaddingX: 0,
    composerPlaceholder: "Ask anything, edit files, run tools",
    outputPad: 0,
    autocompleteMaxVisible: 5,
    composerHistoryLimit: 100,
    quietStartup: false,
    updateCheck: true,
    showStarInvite: true,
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
    onResetToDefaults: noop,
    onAutoCompactChange: noop,
    onShowImagesChange: noop,
    onImageWidthCellsChange: noop,
    onAutoResizeImagesChange: noop,
    onBlockImagesChange: noop,
    onEnableSkillCommandsChange: noop,
    onSteeringModeChange: noop,
    onFollowUpModeChange: noop,
    onToolExecutionModeChange: noop,
    onWorkingIndicatorChange: noop,
    onShowWorkingStatusChange: noop,
    onTransportChange: noop,
    onHttpIdleTimeoutMsChange: noop,
    onThinkingLevelChange: noop,
    onThemeChange: noop,
    onAppearanceChange: noop,
    onHideThinkingBlockChange: noop,
    onToolOutputExpandedChange: noop,
    onShowCacheMissNoticesChange: noop,
    onCollapseChangelogChange: noop,
    onEnableInstallTelemetryChange: noop,
    onEnableTelemetryChange: noop,
    onTreeFilterModeChange: noop,
    onShowHardwareCursorChange: noop,
    onEditorPaddingXChange: noop,
    onComposerPlaceholderChange: noop,
    onOutputPadChange: noop,
    onAutocompleteMaxVisibleChange: noop,
    onComposerHistoryLimitChange: noop,
    onQuietStartupChange: noop,
    onUpdateCheckChange: noop,
    onShowStarInviteChange: noop,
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
      {
        path: "/tmp/first",
        name: "first-extension",
        description:
          "first description. Use it when checking loaded package state. Primary capability: package registry.",
        source: "npm:first",
      },
      { path: "/tmp/second", name: "second-extension", description: "", source: "npm:second" },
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

  it("names the settings tab extensions", () => {
    expect(settingsCategoryLabel("extensions")).toBe("extensions");
  });

  it("shows the loaded extension registry and package count", () => {
    const { seam } = extensionsSeam();
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const text = selector.render(80).join("\n");
    expect(text).toContain("loaded extensions");
    expect(text).toContain("2 loaded");
    expect(text).toContain("extension packages");
    expect(text).toContain("1 package");
  });

  it("lists loaded extension names inside the registry submenu", () => {
    const { seam } = extensionsSeam();
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-installed-extensions");
    const text = selector.render(80).join("\n");
    expect(text).toContain("first-extension");
    expect(text).toContain("second-extension");
    expect(text).toContain("first description");
    expect(text).toContain("capability: package registry");
    expect(text).not.toContain("/tmp/first");
    expect(text).not.toContain("/tmp/second");
  });

  it("separates loaded extensions by ownership", () => {
    const { seam } = extensionsSeam({
      installed: [
        { path: "/tmp/notify", name: "notify", description: "core", source: "npm:notify" },
        {
          path: "/tmp/swagger",
          name: "swagger",
          description: "optional",
          source: "npm:swagger",
        },
        {
          path: "/tmp/community",
          name: "community-extension",
          description: "third party",
          source: "npm:community-extension",
        },
      ],
    });
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    selector.render(100, context(regions));
    activate(selector, regions, "settings-item-installed-extensions");
    expect(selector.render(100).join("\n")).toContain("── core");
    selector.handleInput("\u001b[B");
    selector.handleInput("\u001b[B");
    const text = selector.render(100).join("\n");
    expect(text).toContain("── optional");
    expect(text).toContain("── third-party");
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

  it("keeps the loaded registry harmless when no extensions are loaded", () => {
    const { seam } = extensionsSeam({ installed: [] });
    const selector = new SettingsSelectorComponent(
      { ...config(), extensions: seam, settingsDeepLink: "extensions" },
      callbacks(),
    );
    const text = selector.render(80).join("\n");
    expect(text).toContain("0 loaded");
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    activate(selector, regions, "settings-item-installed-extensions");
    expect(selector.render(80).join("\n")).toContain("no extensions loaded");
  });

  it("mounts extension-owned catalog content directly in the tab", () => {
    const { seam } = extensionsSeam();
    const inputs: string[] = [];
    let disposed = false;
    const selector = new SettingsSelectorComponent(
      {
        ...config(),
        extensions: seam,
        settingsDeepLink: "extensions",
        contributions: [
          {
            id: "extension-ext-catalog",
            tab: "extensions",
            category: "extensions",
            label: "extensions",
            description: "browse, install, and remove optional extensions",
            currentValue: "open",
            open: noop,
            content: () => ({
              invalidate: noop,
              render: () => ["direct extension catalog"],
              handleInput: (data) => {
                inputs.push(data);
              },
              dispose: () => {
                disposed = true;
              },
            }),
          },
        ],
      },
      callbacks(),
    );

    const text = selector.render(80).join("\n");
    expect(text).toContain("direct extension catalog");
    expect(text).toContain("esc back");
    expect(text).not.toContain("loaded extensions");
    expect(text).not.toContain("extension packages");
    selector.handleInput("x");
    expect(inputs).toEqual(["x"]);
    selector.handleInput("\u001b");
    expect(inputs).toEqual(["x"]);
    expect(disposed).toBe(true);
    expect(selector.render(80).join("\n")).not.toContain("direct extension catalog");
  });

  it("keeps an omitted extension value renderable while preserving empty values", () => {
    const selector = new SettingsSelectorComponent(
      {
        ...config(),
        contributions: [
          {
            id: "extension-empty-value",
            tab: "extensions",
            category: "extensions",
            label: "empty value",
            description: "exercise the extension value boundary",
            currentValue: undefined as unknown as string,
            open: noop,
          },
          {
            id: "extension-space-value",
            tab: "extensions",
            category: "extensions",
            label: "space value",
            description: "preserve a valid space-only value",
            currentValue: " ",
            open: noop,
          },
        ],
        settingsDeepLink: "extensions",
      },
      callbacks(),
    );

    expect(() => selector.render(160)).not.toThrow();
    const text = selector.render(160).join("\n");
    expect(text).toContain("empty value");
    expect(text).toContain("space value");
  });

  it("settles direct content cancellation before leaving the tab", () => {
    let nested = true;
    let disposed = false;
    const selector = new SettingsSelectorComponent(
      {
        ...config(),
        settingsDeepLink: "extensions",
        contributions: [
          {
            id: "extension-nested-content",
            tab: "extensions",
            category: "extensions",
            label: "nested content",
            description: "exercise nested cancellation",
            currentValue: "open",
            open: noop,
            content: () => ({
              cancelClaim: {
                rung: "focused-layer",
                isActive: () => nested,
                settle: () => {
                  nested = false;
                },
              },
              invalidate: noop,
              render: () => [nested ? "nested state" : "root state"],
              dispose: () => {
                disposed = true;
              },
            }),
          },
        ],
      },
      callbacks(),
    );

    expect(selector.render(80).join("\n")).toContain("nested state");
    selector.handleInput("\u001b");
    expect(selector.render(80).join("\n")).toContain("root state");
    expect(disposed).toBe(false);
    selector.handleInput("\u001b");
    expect(disposed).toBe(true);
  });
});
