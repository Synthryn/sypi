import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type RenderContext, type RenderedRegion, visibleWidth } from "@synthryn/sypi-tui";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getBuiltinSlashCommands } from "../src/core/command-manifest.ts";
import { resolveBuiltinSlashCommandAlias } from "../src/core/slash-commands.ts";
import type { SettingsContribution } from "../src/core/tui/settings-contributions.ts";
import {
  SettingsSelectorComponent,
  type SettingsCallbacks,
  type SettingsConfig,
} from "../src/modes/interactive/components/settings-selector.ts";
import {
  categorizeSetting,
  settingsCategories,
} from "../src/modes/interactive/components/settings-catalog.ts";
import { applySettingChange } from "../src/modes/interactive/components/settings-apply.ts";
import { buildSettingsRowCatalog } from "../src/modes/interactive/components/settings-rows.ts";
import { debugEnvironmentRows } from "../src/modes/interactive/components/settings-debug.ts";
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
  let stdoutRows: PropertyDescriptor | undefined;

  beforeEach(() => {
    initTheme("dark");
    stdoutRows = Object.getOwnPropertyDescriptor(process.stdout, "rows");
    Object.defineProperty(process.stdout, "rows", { value: 40, configurable: true });
  });

  afterEach(() => {
    if (stdoutRows === undefined) delete (process.stdout as { rows?: number }).rows;
    else Object.defineProperty(process.stdout, "rows", stdoutRows);
  });

  it("opens inline slash search and jumps to a setting across categories", () => {
    const selector = new SettingsSelectorComponent(config(), callbacks());
    selector.handleInput("/");
    expect(selector.render(80).join("\n")).toContain("settings · search");
    for (const character of "http idle") selector.handleInput(character);
    expect(selector.render(80).join("\n")).toContain("HTTP idle timeout");
    selector.handleInput("\r");
    const jumped = selector.render(80).join("\n");
    expect(jumped).toContain("integrations");
    expect(jumped).toContain("HTTP idle timeout");
    expect(jumped).toContain("network & transport");
  });

  it.each(widths)("keeps search aligned inside the settings board at %i columns", (width) => {
    const selector = new SettingsSelectorComponent(config(), callbacks());
    const regions: RenderedRegion[] = [];
    selector.handleInput("/");
    const lines = selector.render(width, context(regions));
    const text = lines.join("\n");

    expect(lines).toHaveLength(40);
    expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    expect(text).toContain(width < 88 ? "settings · search" : "search all settings");
    expect(text).toContain("type a setting");
    expect(text).toContain("enter/click jump");
    expect(text).not.toContain("╭");
    expect(regions.some((region) => region.id === "settings-search-result-0")).toBe(true);
    expect(regions.some((region) => region.id === "settings-nav-categories")).toBe(width >= 88);
    expect((lines[1] ?? "").includes("details")).toBe(width >= 120);
  });

  it("gives pointer activation the same cross-category search jump", () => {
    const selector = new SettingsSelectorComponent(config(), callbacks());
    selector.handleInput("/");
    for (const character of "http idle") selector.handleInput(character);
    const regions: RenderedRegion[] = [];
    selector.render(160, context(regions));
    regions
      .find((region) => region.id === "settings-search-result-0")
      ?.handlePointer({ kind: "activate", column: 0, row: 0 });

    const jumped = selector.render(160).join("\n");
    expect(jumped).toContain("integrations");
    expect(jumped).toContain("HTTP idle timeout");
    expect(jumped).not.toContain("search all settings");
  });

  it("shows a useful empty search state and restores the board on escape", () => {
    const selector = new SettingsSelectorComponent(config(), callbacks());
    selector.handleInput("/");
    for (const character of "zzzzqqqqxxxx") selector.handleInput(character);
    const empty = selector.render(80).join("\n");
    expect(empty).toContain('no settings match "zzzzqqqqxxxx"');
    expect(empty).toContain("backspace edit · esc close");

    selector.handleInput("\u001b");
    const restored = selector.render(80).join("\n");
    expect(restored).toContain("settings · categories");
    expect(restored).not.toContain("settings · search");
  });

  it("surfaces previously hand-edit-only settings rows in their categories", () => {
    const catalog = buildSettingsRowCatalog(config(), callbacks());
    const rows = catalog.build(noop);
    const expected: ReadonlyArray<readonly [string, string]> = [
      ["working-status", "interaction"],
      ["tool-execution-mode", "tools"],
      ["tool-output-expanded", "interaction"],
      ["double-escape-action", "interaction"],
      ["composer-placeholder", "interaction"],
      ["external-editor", "interaction"],
      ["branch-summary-skip-prompt", "context"],
      ["branch-summary-reserve", "context"],
      ["retry-enabled", "diagnostics"],
      ["retry-max-retries", "diagnostics"],
      ["retry-base-delay", "diagnostics"],
      ["retry-failover-models", "diagnostics"],
      ["retry-provider-timeout", "diagnostics"],
      ["retry-provider-retries", "diagnostics"],
      ["retry-provider-max-delay", "diagnostics"],
      ["analytics", "diagnostics"],
      ["telemetry", "diagnostics"],
      ["transport", "integrations"],
      ["http-idle-timeout", "integrations"],
      ["http-proxy", "integrations"],
      ["websocket-timeout", "integrations"],
      ["shell-path", "shell"],
      ["shell-command-prefix", "shell"],
      ["npm-command", "shell"],
      ["session-dir", "files"],
      ["code-block-indent", "appearance"],
      ["star-invite", "advanced"],
      ["budget-minimal", "context"],
      ["budget-low", "context"],
      ["budget-medium", "context"],
      ["budget-high", "context"],
    ];
    for (const [id, category] of expected) {
      const row = rows.find((item) => item.id === id);
      expect(row, `row ${id}`).toBeDefined();
      expect(categorizeSetting(id), `category of ${id}`).toBe(category);
      expect(row?.description, `description of ${id}`).not.toBe("");
    }
    expect(rows.find((item) => item.id === "composer-placeholder")).toMatchObject({
      currentValue: "default",
      description: expect.stringContaining("never sent"),
    });
    expect(rows.find((item) => item.id === "compaction-reserve")).toBeDefined();
    expect(rows.find((item) => item.id === "compaction-keep-recent")).toBeDefined();
    for (const nestedGroupId of [
      "compaction",
      "warnings",
      "branch-summary",
      "retry",
      "shell",
      "thinking-budgets",
    ]) {
      expect(
        rows.find((item) => item.id === nestedGroupId),
        nestedGroupId,
      ).toBeUndefined();
    }
    expect(rows.find((item) => item.id === "install-telemetry")?.description).toContain(
      "HTTP-Referer=https://synthryn.com/sypi",
    );
    expect(rows.find((item) => item.id === "analytics")?.description).toContain(
      "sypi.command, sypi.tool, sypi.feature, and sypi.error",
    );
    expect(rows.find((item) => item.id === "analytics")?.description).toContain(
      "never source code, file contents, paths, prompts",
    );
    expect(rows.find((item) => item.id === "telemetry")?.description).toContain(
      "~/.sypi/telemetry/telemetry.db",
    );
    expect(rows.find((item) => item.id === "telemetry")?.description).toContain("core-owned");
    expect(rows.find((item) => item.id === "telemetry")?.description).toContain(
      "no extension package",
    );
  });

  it("keeps the models category to model lookup and thinking only", () => {
    const catalog = buildSettingsRowCatalog({ ...config(), ...modelConfig() }, callbacks());
    const rows = catalog.build(noop);
    expect(
      rows.filter((item) => categorizeSetting(item.id) === "models").map((item) => item.id),
    ).toEqual(["models", "thinking"]);
  });

  it("opens a rich debug tab and masks provider environment values", () => {
    const notices: string[] = [];
    let debugEnabled = false;
    const debug = {
      isEnabled: () => debugEnabled,
      setEnabled: (enabled: boolean) => {
        debugEnabled = enabled;
      },
      readEnvironment: () => ({
        SYPI_DEBUG: "1",
        OPENAI_API_KEY: "sk-test-secret-value",
        TERM: "xterm-256color",
      }),
      readRuntime: () => [
        {
          title: "test",
          rows: [{ label: "probe", value: "ok", detail: "deterministic test fact" }],
        },
      ],
      readHealth: () => [
        { label: "settings load", value: "pass", detail: "deterministic test fact" },
      ],
      readTrace: () => [
        { label: "00:00:00.000 · turn ended", value: "ok", detail: "deterministic test fact" },
      ],
      readProvenance: () => [
        {
          title: "effective configuration",
          rows: [{ label: "model", value: "test/model", detail: "deterministic test fact" }],
        },
      ],
      readRenderProbe: () => [
        { label: "overflow lines", value: "0", detail: "deterministic test fact" },
      ],
      copySafeReport: async () => true,
      writeLog: () => "/tmp/sypi-debug.log",
      onNotice: (message: string, level: "info" | "warning" | "error") => {
        notices.push(`${level}:${message}`);
      },
    };
    const debugRowIds = buildSettingsRowCatalog({ ...config(), debug }, callbacks())
      .build(noop)
      .filter((row) => row.id.startsWith("debug-"))
      .map((row) => row.id);
    expect(debugRowIds).toEqual([
      "debug-mode",
      "debug-log",
      "debug-environment",
      "debug-runtime",
      "debug-usage",
      "debug-context",
      "debug-tool-results",
      "debug-session-storage",
      "debug-resources",
      "debug-extensions",
      "debug-permissions",
      "debug-audit",
      "debug-network",
      "debug-subagents",
      "debug-lifecycle",
      "debug-recovery",
      "debug-health",
      "debug-trace",
      "debug-provenance",
      "debug-copy-safe-report",
      "debug-terminal",
      "debug-render",
      "debug-session",
      "debug-providers",
      "debug-paths",
      "debug-tools",
      "debug-diagnostics",
      "debug-performance",
    ]);
    const advanced = new SettingsSelectorComponent(
      { ...config(), debug, settingsDeepLink: "advanced" },
      callbacks(),
    );
    advanced.handleInput("\u001b[D");
    expect(advanced.render(80).join("\n")).not.toContain(" debug");
    advanced.handleInput("\u001b[C");
    advanced.handleInput("\r");
    expect(debug.isEnabled()).toBe(true);
    advanced.handleInput("\u001b[D");
    expect(advanced.render(80).join("\n")).toContain(" debug");

    const selector = new SettingsSelectorComponent(
      { ...config(), debug, settingsDeepLink: "debug" },
      callbacks(),
    );

    const debugText = selector.render(80).join("\n");
    expect(debugText).toContain("write debug log");
    expect(debugText).toContain("environment variables");
    expect(debugText).toContain("runtime snapshot");
    for (const width of widths) {
      expect(selector.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
    }

    selector.handleInput("\r");
    expect(selector.render(80).join("\n")).toContain("write capture");
    selector.handleInput("\u001b");
    selector.handleInput("\u001b[B");
    selector.handleInput("\r");
    for (const character of "openai") selector.handleInput(character);
    const environmentText = selector.render(80).join("\n");
    expect(environmentText).toContain("OPENAI_API_KEY");
    expect(environmentText).toContain("set · masked");
    expect(environmentText).not.toContain("sk-test-secret-value");

    const rows = debugEnvironmentRows({
      OPENAI_API_KEY: "sk-test-secret-value",
      SYPI_DEBUG: "1",
    });
    expect(rows.find((row) => row.name === "OPENAI_API_KEY")?.displayValue).toBe("set · masked");
    expect(notices).toEqual([]);

    advanced.handleInput("\u001b[C");
    advanced.handleInput("\r");
    expect(debug.isEnabled()).toBe(false);
    advanced.handleInput("\u001b[D");
    expect(advanced.render(80).join("\n")).not.toContain(" debug");
  });

  it("routes newly surfaced row values to their callbacks", () => {
    const routes: string[] = [];
    const callbacksWithRoutes: SettingsCallbacks = {
      ...callbacks(),
      onDoubleEscapeActionChange: (action) => routes.push(`double-escape:${action}`),
      onToolExecutionModeChange: (mode) => routes.push(`tool-execution:${mode}`),
      onShowWorkingStatusChange: (shown) => routes.push(`working-status:${shown}`),
      onEnableAnalyticsChange: (enabled) => routes.push(`analytics:${enabled}`),
      onEnableTelemetryChange: (enabled) => routes.push(`telemetry:${enabled}`),
      onWebSocketConnectTimeoutMsChange: (timeoutMs) => routes.push(`websocket:${timeoutMs}`),
      onHttpProxyChange: (proxy) => routes.push(`proxy:${String(proxy)}`),
      onSessionDirChange: (dir) => routes.push(`session:${String(dir)}`),
      onExternalEditorChange: (command) => routes.push(`editor:${String(command)}`),
      onComposerPlaceholderChange: (placeholder) =>
        routes.push(`placeholder:${String(placeholder)}`),
      onCodeBlockIndentChange: (indent) => routes.push(`indent:${indent}`),
      onShowStarInviteChange: (enabled) => routes.push(`star-invite:${enabled}`),
      onToolOutputExpandedChange: (expanded) => routes.push(`tools:${expanded}`),
      onComposerHistoryLimitChange: (limit) => routes.push(`history:${String(limit)}`),
    };
    const contributions: ReadonlyMap<string, SettingsContribution> = new Map();
    applySettingChange("double-escape-action", "fork", callbacksWithRoutes, contributions);
    applySettingChange("tool-execution-mode", "sequential", callbacksWithRoutes, contributions);
    applySettingChange("working-status", "hidden", callbacksWithRoutes, contributions);
    applySettingChange("analytics", "true", callbacksWithRoutes, contributions);
    applySettingChange("telemetry", "true", callbacksWithRoutes, contributions);
    applySettingChange("websocket-timeout", "0", callbacksWithRoutes, contributions);
    applySettingChange("http-proxy", "unset", callbacksWithRoutes, contributions);
    applySettingChange("http-proxy", "http://127.0.0.1:8080", callbacksWithRoutes, contributions);
    applySettingChange("session-dir", "unset", callbacksWithRoutes, contributions);
    applySettingChange("external-editor", "default", callbacksWithRoutes, contributions);
    applySettingChange("composer-placeholder", "Make it mine", callbacksWithRoutes, contributions);
    applySettingChange("composer-placeholder", "default", callbacksWithRoutes, contributions);
    applySettingChange("code-block-indent", "    ", callbacksWithRoutes, contributions);
    applySettingChange("star-invite", "false", callbacksWithRoutes, contributions);
    applySettingChange("tool-output-expanded", "expanded", callbacksWithRoutes, contributions);
    applySettingChange("composer-history-limit", "250", callbacksWithRoutes, contributions);
    expect(routes).toEqual([
      "double-escape:fork",
      "tool-execution:sequential",
      "working-status:false",
      "analytics:true",
      "telemetry:true",
      "websocket:0",
      "proxy:undefined",
      "proxy:http://127.0.0.1:8080",
      "session:undefined",
      "editor:undefined",
      "placeholder:Make it mine",
      "placeholder:undefined",
      "indent:    ",
      "star-invite:false",
      "tools:true",
      "history:250",
    ]);
  });

  it.each(widths)("keeps the working-status control width-safe at %i columns", (width) => {
    const selector = new SettingsSelectorComponent(
      { ...config(), settingsDeepLink: "interaction/working-status" },
      callbacks(),
    );
    const lines = selector.render(width);

    expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    expect(lines.join("\n")).toContain("working status");
  });

  it.each(widths)("keeps the star invite preference usable at %i columns", (width) => {
    const selector = new SettingsSelectorComponent(
      { ...config(), settingsDeepLink: "advanced/star-invite" },
      callbacks(),
    );
    const regions: RenderedRegion[] = [];
    const lines = selector.render(width, context(regions));

    expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    expect(regions.some((region) => region.id === "settings-item-star-invite")).toBe(true);
  });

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
      keyboard.handleInput("\u001b[B");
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
      const modelControls: RenderedRegion[] = [];
      pointer.render(width, context(modelControls));
      modelControls
        .find((region) => region.id === "settings-item-scope:all")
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
        expect(keyboardReturn.join("\n")).toContain(width < 56 ? "appearance" : "settings");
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
        expect(pointerReturn.join("\n")).toContain(width < 56 ? "appearance" : "settings");
        expect(pointerReturn.every((line) => visibleWidth(line) <= width)).toBe(true);
      } finally {
        rmSync(agentDir, { recursive: true, force: true });
      }
    },
  );
});
