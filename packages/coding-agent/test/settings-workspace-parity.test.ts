import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  acceptsPointer,
  type RenderContext,
  type RenderedRegion,
  visibleWidth,
} from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OverlayFactory, OverlayHost, OverlayHostOptions } from "../src/core/tui/overlay.ts";
import { openSettingsWorkspace } from "../src/core/tui/settings-workspace.ts";
import { writeProfileDocument } from "../src/core/profile.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import { ThemeGalleryComponent } from "../src/modes/interactive/components/theme-gallery.ts";
import { settingsCategories } from "../src/modes/interactive/components/settings-catalog.ts";
import type { SettingsContribution } from "../src/core/tui/settings-contributions.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const widths = [20, 80, 160] as const;
const noop = (): void => {};

function context(regions: RenderedRegion[], row = 0, column = 0): RenderContext {
  const current: RenderContext = {
    publish: (region) =>
      regions.push({ ...region, row: row + region.row, column: column + region.column }),
    offset: (rows, columns = 0) => context(regions, row + rows, column + columns),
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

function callbacks(changes: boolean[]): SettingsCallbacks {
  return {
    onProfilesOpen: noop,
    onResetOnboarding: noop,
    onResetToDefaults: noop,
    onAutoCompactChange: (value) => changes.push(value),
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

describe("Settings workspace parity", () => {
  beforeEach(() => {
    initTheme("dark");
    // The component sizes its body from process.stdout.rows; pin it so the
    // viewport-filling layout renders identically on TTY and piped runs.
    Object.defineProperty(process.stdout, "rows", { value: 40, configurable: true });
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    delete (process.stdout as { rows?: number }).rows;
  });

  it("mounts the settings workspace fullscreen, sized from the terminal viewport", () => {
    let captured: (OverlayHostOptions & { readonly overlay?: boolean }) | undefined;
    const host: OverlayHost = {
      custom: <T>(
        _factory: OverlayFactory<T>,
        options?: OverlayHostOptions & { readonly overlay?: boolean },
      ) => {
        captured = options;
        return new Promise<T>(() => {});
      },
    };
    const viewport = { columns: 240, rows: 60 };
    openSettingsWorkspace<void>({
      host,
      factory: () => new SettingsSelectorComponent(config(), callbacks([])),
      frame: { title: "Settings", cancelValue: () => undefined, viewport: () => viewport },
    });

    expect(captured?.overlay).toBe(true);
    const geometry =
      typeof captured?.overlayOptions === "function"
        ? captured.overlayOptions()
        : captured?.overlayOptions;
    expect(geometry).toMatchObject({
      anchor: "center",
      fullscreen: true,
      pointerPolicy: "full",
      maxHeight: "100%",
      width: 240,
    });
  });

  it("keeps settings fullscreen on a wide terminal instead of a capped card", () => {
    let captured: (OverlayHostOptions & { readonly overlay?: boolean }) | undefined;
    const host: OverlayHost = {
      custom: <T>(
        _factory: OverlayFactory<T>,
        options?: OverlayHostOptions & { readonly overlay?: boolean },
      ) => {
        captured = options;
        return new Promise<T>(() => {});
      },
    };
    const viewport = { columns: 240, rows: 60 };
    openSettingsWorkspace<void>({
      host,
      factory: () => new SettingsSelectorComponent(config(), callbacks([])),
      frame: { title: "Settings", cancelValue: () => undefined, viewport: () => viewport },
    });
    const geometry =
      typeof captured?.overlayOptions === "function"
        ? captured.overlayOptions()
        : captured?.overlayOptions;
    // Full width tracks the terminal: no 90-column cap reads as a third.
    expect(geometry?.width).toBe(240);
    expect(geometry?.maxHeight).toBe("100%");
  });

  it.each(widths)("publishes board pointer regions at their visual rows at %i columns", (width) => {
    const selector = new SettingsSelectorComponent(config(), callbacks([]));
    const regions: RenderedRegion[] = [];
    const lines = selector.render(width, context(regions));
    // Wide surfaces start their pointer rail on the second header row; narrow
    // surfaces spend that row on content so nested pickers remain usable.
    expect(lines.length).toBe(40);
    const category = regions.find((region) => region.id === "settings-item-category:profiles");
    expect(category).toBeDefined();
    expect(category?.row).toBe(width < 88 ? 1 : 2);
    expect(category?.column).toBe(0);
  });

  it.each(widths.filter((entry) => entry >= 88))(
    "publishes settings pointer regions alongside the sidebar at %i columns",
    (width) => {
      const selector = new SettingsSelectorComponent(config(), callbacks([]));
      const regions: RenderedRegion[] = [];
      selector.render(width, context(regions));
      const settingsRow = regions.find((region) => region.id === "settings-item-profiles");
      // The settings pane starts below the 3-row header, at the sidebar width
      // plus the column separator.
      expect(settingsRow?.row).toBeGreaterThanOrEqual(3);
      const sidebarWidth = Math.min(26, Math.max(20, Math.floor(width * 0.28)));
      expect(settingsRow?.column).toBe(sidebarWidth + 3);
    },
  );

  it("keeps the wide inspector click-only while preserving focus clicks", () => {
    const selector = new SettingsSelectorComponent(config(), callbacks([]));
    const regions: RenderedRegion[] = [];
    selector.render(160, context(regions));
    const inspector = regions.find((region) => region.id === "settings-inspector");
    expect(inspector).toBeDefined();
    expect(inspector?.clickOnly).toBe(true);
    expect(inspector?.wheelOnly).not.toBe(true);

    inspector?.handlePointer({ kind: "activate", column: 0, row: 0 });
    const settingsFocused = selector.render(160).join("\n");
    expect(settingsFocused).toContain("switchable context policy");

    selector.handleInput("\t");
    const categoriesFocused = selector.render(160).join("\n");
    inspector?.handlePointer({ kind: "dismiss", column: 0, row: 0 });
    expect(selector.render(160).join("\n")).toBe(categoriesFocused);
  });

  it("expands the focused pane and keeps every narrow legend action visible", () => {
    const callbacksForBoard = callbacks([]);
    let closes = 0;
    callbacksForBoard.onCancel = () => {
      closes += 1;
    };

    const selector = new SettingsSelectorComponent(config(), callbacksForBoard);
    const initial = selector.render(160).join("\n");
    expect(initial).not.toContain("switchable context policy");

    const regions: RenderedRegion[] = [];
    selector.render(160, context(regions));
    regions
      .find((region) => region.id === "settings-item-profiles")
      ?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(selector.render(160).join("\n")).toContain("switchable context policy");

    const keyboard = new SettingsSelectorComponent(config(), callbacksForBoard);
    keyboard.handleInput("\t");
    expect(keyboard.render(160).join("\n")).toContain("switchable context policy");
    keyboard.handleInput("\u001b");
    expect(keyboard.render(160).join("\n")).toContain("esc close");
    keyboard.handleInput("\u001b");
    expect(closes).toBe(1);

    const narrow = new SettingsSelectorComponent(
      { ...config(), settingsDeepLink: "permissions" },
      callbacks([]),
    ).render(20);
    const narrowText = narrow.join("\n");
    expect(narrow).toHaveLength(40);
    expect(narrow.every((line) => visibleWidth(line) <= 20)).toBe(true);
    expect(narrowText).toContain("enter/click change");
    expect(narrowText).toContain("type to search");
    expect(narrowText).toContain("tab/← categories");
    expect(narrowText).toContain("esc back");
  });

  it("keeps category guidance and setting actions visible in the wide inspector", () => {
    const selector = new SettingsSelectorComponent(config(), callbacks([]));
    const initial = selector.render(160).join("\n");
    expect(initial).toContain("1 setting");
    expect(initial).toContain("enter/click open category");
    expect(initial).not.toContain("││");

    selector.handleInput("\t");
    const focused = selector.render(160).join("\n");
    expect(focused).toContain("current");
    expect(focused).toContain("action");
    expect(focused).toContain("enter/click open");
  });

  it("renders extension-owned tabs with the same rail and row behavior", () => {
    const contribution: SettingsContribution = {
      id: "extension-lab-mode",
      tab: "extension-lab",
      category: "extension-lab",
      group: "experiments",
      label: "lab mode",
      description: "toggle the extension experiment",
      currentValue: "off",
      values: ["off"],
      open: noop,
    };
    const selector = new SettingsSelectorComponent(
      {
        ...config(),
        tabs: [
          {
            id: "extension-lab",
            label: "lab",
            description: "extension experiments",
            icon: "gauge",
          },
        ],
        contributions: [contribution],
        settingsDeepLink: "extension-lab/lab-mode",
      },
      callbacks([]),
    );
    const regions: RenderedRegion[] = [];
    const lines = selector.render(160, context(regions));
    expect(lines.join("\n")).toContain("lab mode");
    expect(lines.some((line) => line.includes("[") && line.includes("lab"))).toBe(true);
    expect(lines.some((line) => line.includes("─".repeat(32)))).toBe(true);
    expect(regions.find((region) => region.id === "settings-nav-categories")).toBeDefined();
    expect(regions.find((region) => region.id === "settings-nav-content")).toBeDefined();
  });

  it.each(widths)(
    "gives keyboard and pointer activation the same setting result at %i columns",
    (width) => {
      const keyboardChanges: boolean[] = [];
      const keyboard = new SettingsSelectorComponent(
        { ...config(), settingsDeepLink: "context/autocompact" },
        callbacks(keyboardChanges),
      );
      // autocompact is a direct row; enter toggles it without a second board
      keyboard.handleInput("\r");
      expect(keyboardChanges).toEqual([true]);

      const pointerChanges: boolean[] = [];
      const pointer = new SettingsSelectorComponent(config(), callbacks(pointerChanges));
      const regions: RenderedRegion[] = [];
      const lines = pointer.render(width, context(regions));
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      regions
        .find((region) => region.id === "settings-item-category:context")
        ?.handlePointer({ kind: "activate", column: 0, row: 0 });
      const settingsRegions: RenderedRegion[] = [];
      pointer.render(width, context(settingsRegions));
      const setting = settingsRegions.find((region) => region.id === "settings-item-autocompact");
      expect(setting).toBeDefined();
      setting?.handlePointer({ kind: "activate", column: 0, row: 0 });
      expect(pointerChanges).toEqual(keyboardChanges);
    },
  );

  it.each(widths)(
    "keeps appearance navigation reversible by keyboard and pointer at %i columns",
    (width) => {
      const keyboard = new SettingsSelectorComponent(config(), callbacks([]));
      const appearancePosition = settingsCategories().indexOf("appearance");
      for (let index = 0; index < appearancePosition; index++) {
        keyboard.handleInput("\u001b[B");
      }
      keyboard.handleInput("\r");
      for (const character of "appearance") keyboard.handleInput(character);
      keyboard.handleInput("\r");
      expect(keyboard.render(width).join("\n")).toContain("theme gallery");
      keyboard.handleInput("\u001b");
      expect(keyboard.render(width).join("\n")).toContain("appearance");

      const pointer = new SettingsSelectorComponent(config(), callbacks([]));
      const regions: RenderedRegion[] = [];
      pointer.render(width, context(regions));
      const appearance = regions.find(
        (region) => region.id === "settings-item-category:appearance",
      );
      expect(appearance).toBeDefined();
      appearance?.handlePointer({ kind: "activate", column: 0, row: 0 });
      const settingsRegions: RenderedRegion[] = [];
      pointer.render(width, context(settingsRegions));
      const theme = settingsRegions.find((region) => region.id === "settings-item-theme");
      expect(theme).toBeDefined();
      theme?.handlePointer({ kind: "activate", column: 0, row: 0 });
      expect(pointer.render(width).join("\n")).toContain("theme gallery");
      pointer.handleInput("\u001b");
      expect(pointer.render(width).join("\n")).toContain("appearance");
    },
  );

  it("groups settings and makes category search and deep links keyboard/pointer equivalent", () => {
    const keyboard = new SettingsSelectorComponent(
      { ...config(), settingsDeepLink: "permissions" },
      callbacks([]),
    );
    const keyboardText = keyboard.render(80).join("\n");
    expect(keyboardText).toContain("permissions");
    expect(keyboardText).toContain("default project trust");

    const pointer = new SettingsSelectorComponent(config(), callbacks([]));
    const regions: RenderedRegion[] = [];
    pointer.render(80, context(regions));
    regions
      .find((region) => region.id === "settings-item-category:permissions")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    const settingsRegions: RenderedRegion[] = [];
    const rendered = pointer.render(80, context(settingsRegions));
    expect(rendered.join("\n")).toContain("permissions");
    const warning = settingsRegions.find(
      (region) => region.id === "settings-item-default-project-trust",
    );
    expect(warning).toBeDefined();
    warning?.handlePointer({ kind: "hover", column: 0, row: 0 });
    expect(pointer.render(80).join("\n")).toContain("fallback behavior");
  });

  it("opens package usage from Settings by the same keyboard and pointer path", async () => {
    const usage = {
      read: async () => ({
        providers: [],
        warnAt: 75,
        criticalAt: 90,
        freshnessMs: 600_000,
      }),
    };
    const keyboard = new SettingsSelectorComponent(
      { ...config(), usage, settingsDeepLink: "integrations/usage" },
      callbacks([]),
    );
    keyboard.handleInput("\r");
    await Promise.resolve();
    await Promise.resolve();
    expect(keyboard.render(80).join("\n")).toContain("no usage recorded yet");

    const pointer = new SettingsSelectorComponent({ ...config(), usage }, callbacks([]));
    const regions: RenderedRegion[] = [];
    pointer.render(80, context(regions));
    regions
      .find((region) => region.id === "settings-item-category:integrations")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });
    const settingsRegions: RenderedRegion[] = [];
    pointer.render(80, context(settingsRegions));
    const usageRow = settingsRegions.find((region) => region.id === "settings-item-usage");
    expect(usageRow).toBeDefined();
    usageRow?.handlePointer({ kind: "activate", column: 0, row: 0 });
    await Promise.resolve();
    await Promise.resolve();
    expect(pointer.render(80).join("\n")).toContain("no usage recorded yet");
  });

  it("resets onboarding from the advanced category through a confirm step", () => {
    let resets = 0;
    const boardCallbacks = callbacks([]);
    boardCallbacks.onResetOnboarding = () => {
      resets += 1;
    };
    const selector = new SettingsSelectorComponent(
      { ...config(), settingsDeepLink: "advanced" },
      boardCallbacks,
    );
    const regions: RenderedRegion[] = [];
    selector.render(80, context(regions));
    const resetRow = regions.find((region) => region.id === "settings-item-reset-onboarding");
    expect(resetRow).toBeDefined();
    resetRow?.handlePointer({ kind: "activate", column: 0, row: 0 });
    expect(selector.render(80).join("\n")).toContain("reset onboarding");
    selector.handleInput("\u001b[A");
    selector.handleInput("\r");
    expect(resets).toBe(1);

    // The keep path leaves the first-run state untouched.
    const keepSelector = new SettingsSelectorComponent(
      { ...config(), settingsDeepLink: "advanced" },
      boardCallbacks,
    );
    const keepRegions: RenderedRegion[] = [];
    keepSelector.render(80, context(keepRegions));
    keepRegions
      .find((region) => region.id === "settings-item-reset-onboarding")
      ?.handlePointer({
        kind: "activate",
        column: 0,
        row: 0,
      });
    keepSelector.handleInput("\r");
    expect(resets).toBe(1);
  });

  it.each(widths)(
    "keeps the profile tab inside Settings and returns to category navigation at %i columns",
    (width) => {
      const agentDir = mkdtempSync(join(tmpdir(), "sypi-settings-profile-"));
      mkdirSync(join(agentDir, "profiles"));
      const profiles = {
        agentDir,
        activeProfile: () => "personal",
        onUse: noop,
        onNotice: noop,
      };
      try {
        const keyboard = new SettingsSelectorComponent({ ...config(), profiles }, callbacks([]));
        keyboard.handleInput("\r");
        expect(keyboard.render(width).join("\n")).toContain("profiles");
        keyboard.handleInput("\u001b");
        const keyboardReturn = keyboard.render(width);
        expect(keyboardReturn.join("\n")).toContain(width < 56 ? "appearance" : "settings");

        const pointer = new SettingsSelectorComponent({ ...config(), profiles }, callbacks([]));
        const categories: RenderedRegion[] = [];
        pointer.render(width, context(categories));
        categories
          .find((region) => region.id === "settings-item-category:profiles")
          ?.handlePointer({
            kind: "activate",
            column: 0,
            row: 0,
          });
        expect(pointer.render(width).join("\n")).toContain("profiles");
        pointer.handleInput("\u001b");
        const pointerReturn = pointer.render(width);
        expect(pointerReturn.join("\n")).toContain(width < 56 ? "appearance" : "settings");
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    },
  );

  it("re-arms the faint wash after resets inside an unfocused surface row", () => {
    const agentDir = mkdtempSync(join(tmpdir(), "sypi-settings-faint-"));
    mkdirSync(join(agentDir, "profiles"));
    writeProfileDocument(agentDir, "personal", { model: "provider/personal" });
    const profiles = {
      agentDir,
      activeProfile: () => "personal",
      onUse: noop,
      onNotice: noop,
    };
    try {
      const selector = new SettingsSelectorComponent({ ...config(), profiles }, callbacks([]));
      // profiles -> workspace -> pick personal -> editor actions. The open
      // JSON editor captures tab for itself, so the pane switch back to the
      // categories happens from the actions list.
      selector.handleInput("\r");
      selector.handleInput("\r");
      // back to category focus: the editor actions surface renders faint-wrapped
      selector.handleInput("\t");
      const regions: RenderedRegion[] = [];
      const lines = selector.render(160, context(regions));
      const faintLines = lines.filter(
        (line) => line.includes("\x1b[2m") && line.includes("\x1b[0m"),
      );
      expect(faintLines.length).toBeGreaterThan(0);
      for (const line of faintLines) {
        const separator = line.indexOf("│");
        const tail = line.slice(
          line.indexOf("\x1b[2m") + 4,
          separator === -1 ? undefined : separator,
        );
        const segments = tail.split("\x1b[0m");
        for (let index = 1; index < segments.length; index += 1) {
          expect(segments[index]?.startsWith("\x1b[2m")).toBe(true);
        }
      }
    } finally {
      rmSync(agentDir, { recursive: true, force: true });
    }
  });

  it.each(widths)(
    "opens host contributions through keyboard and pointer at %i columns",
    (width) => {
      let keyboardOpens = 0;
      const keyboard = new SettingsSelectorComponent(
        {
          ...config(),
          settingsDeepLink: "diagnostics/extension-doctor",
          contributions: [
            {
              id: "extension-doctor",
              category: "diagnostics",
              label: "Diagnostics",
              description: "Run read-only health checks",
              currentValue: "open",
              open: () => {
                keyboardOpens += 1;
              },
            },
          ],
        },
        callbacks([]),
      );
      keyboard.handleInput("\r");
      expect(keyboardOpens).toBe(1);

      let pointerOpens = 0;
      const pointer = new SettingsSelectorComponent(
        {
          ...config(),
          contributions: [
            {
              id: "extension-doctor",
              category: "diagnostics",
              label: "Diagnostics",
              description: "Run read-only health checks",
              currentValue: "open",
              open: () => {
                pointerOpens += 1;
              },
            },
          ],
        },
        callbacks([]),
      );
      const regions: RenderedRegion[] = [];
      pointer.render(width, context(regions));
      regions
        .find((region) => region.id === "settings-item-category:diagnostics")
        ?.handlePointer({ kind: "activate", column: 0, row: 0 });
      const settingsRegions: RenderedRegion[] = [];
      const lines = pointer.render(width, context(settingsRegions));
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
      settingsRegions
        .find((region) => region.id === "settings-item-extension-doctor")
        ?.handlePointer({
          kind: "activate",
          column: 0,
          row: 0,
        });
      expect(pointerOpens).toBe(keyboardOpens);
    },
  );

  it("keeps text selection outside Settings input and carries non-color cues through all capability modes", () => {
    const shiftedClick = {
      type: "pointer" as const,
      action: "press" as const,
      button: 0,
      rawButton: 4,
      column: 0,
      row: 0,
      data: "\u001b[<4;1;1M",
    };
    expect(acceptsPointer("full", shiftedClick)).toBe(false);

    for (const colorDepth of ["truecolor", "256color", "16color"] as const) {
      for (const reducedMotion of [false, true]) {
        const gallery = new ThemeGalleryComponent({
          currentTheme: "dark",
          availableThemes: [
            { name: "dark", path: undefined },
            { name: "light", path: undefined },
          ],
          presentationCapabilities: {
            colorDepth,
            unicode: true,
            enhancedGlyphs: true,
            reducedMotion,
          },
          onPreview: noop,
          onSelect: noop,
          onCancel: noop,
        });
        for (const width of widths) {
          const lines = gallery.render(width);
          expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
          expect(lines.join("\n")).toContain("cue");
        }
      }
    }
  });

  it("keeps Settings legible without color escapes when color is disabled", () => {
    vi.stubEnv("NO_COLOR", "1");
    initTheme("dark");
    const selector = new SettingsSelectorComponent(
      { ...config(), settingsDeepLink: "appearance/theme" },
      callbacks([]),
    );
    selector.handleInput("\r");
    for (const width of widths) {
      const rendered = selector.render(width).join("\n");
      expect(rendered).toContain("theme gallery");
      expect(rendered).toContain("cue");
      for (const code of ["3", "9", "38;", "4", "10", "48;"]) {
        expect(rendered).not.toContain(`\u001b[${code}`);
      }
    }
  });
});
