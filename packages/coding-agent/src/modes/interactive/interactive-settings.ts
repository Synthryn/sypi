import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentSession } from "../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import { configureHttpDispatcher, formatHttpIdleTimeoutMs } from "../../core/http-dispatcher.ts";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import { resolveEffectiveProfile, type EffectiveProfileOptions } from "../../core/profile.ts";
import type { OverlayFactory, OverlayHostOptions } from "../../core/tui/overlay.ts";
import { openSettingsWorkspace } from "../../core/tui/settings-workspace.ts";
import type { SessionManager } from "../../core/session-manager.ts";
import type { SettingsManager } from "../../core/settings-manager.ts";
import { createRuntimeUsageSnapshotReader } from "../../core/usage-runtime.ts";
import type { StatuslineLiveHooks } from "../../core/statusline-live-hooks.ts";
import { visibleWidth, type Container, type EditorComponent, type TUI } from "@synthryn/sypi-tui";
import { AssistantMessageComponent } from "./components/assistant-message.ts";
import type { ComposerEditor } from "./components/composer-editor.ts";
import { CustomMessageComponent } from "./components/custom-message.ts";
import { SettingsSelectorComponent } from "./components/settings-selector.ts";
import {
  createSettingsPermissionsSeam,
  createSettingsStatuslineSeam,
} from "./components/settings-seams.ts";
import type { PresentationProfileSelectorComponent } from "./components/presentation-profile-selector.ts";
import { ToolExecutionComponent } from "./components/tool-execution.ts";
import type { StatusIndicator } from "./components/status-indicator.ts";
import { UserMessageComponent } from "./components/user-message.ts";
import {
  DEFAULT_THEME,
  getAvailableThemes,
  resolveThemeSetting,
  setRegisteredThemes,
} from "./theme/theme.ts";
import type { InteractiveThemeController } from "./theme/theme-controller.ts";
import type { LoginFlow } from "./login-flow.ts";
import { createInteractiveModelSettings } from "./interactive-settings-models.ts";
import { debugEnvironmentRows, type DebugSnapshotSection } from "./components/settings-debug.ts";
import { APP_NAME, getDebugLogPath, VERSION } from "../../config.ts";

export interface InteractiveSettingsHost {
  readonly ui: TUI;
  readonly runtimeHost: AgentSessionRuntime;
  readonly session: AgentSession;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;
  readonly keybindings: KeybindingsManager;
  readonly themeController: InteractiveThemeController;
  readonly loginFlow: Pick<LoginFlow, "handleLoginCommand">;
  readonly statuslineHooks: StatuslineLiveHooks | undefined;
  readonly defaultEditor: ComposerEditor;
  readonly editor: EditorComponent;
  readonly chatContainer: Container;
  readonly statusContainer: Container;
  readonly activeStatusIndicator: StatusIndicator | undefined;
  readonly streamingComponent: AssistantMessageComponent | undefined;
  hideThinkingBlock: boolean;
  outputPad: number;
  profileOptions(): EffectiveProfileOptions;
  presentationSettingSummary(): string;
  createPresentationProfileSelector(onDone: () => void): PresentationProfileSelectorComponent;
  showExtensionCustom<T>(
    factory: OverlayFactory<T>,
    options?: OverlayHostOptions & { overlay?: boolean },
  ): Promise<T>;
  showExtensionNotify(message: string, type?: "info" | "warning" | "error"): void;
  showStatus(message: string): void;
  showWarning(message: string): void;
  showError(message: string): void;
  setupAutocompleteProvider(): void;
  updateEditorBorderColor(): void;
  rebuildChatFromMessages(): void;
  startFirstRunSetup(intent: "onboarding" | "defaults"): Promise<void>;
}

function debugRuntimeSections(host: InteractiveSettingsHost): readonly DebugSnapshotSection[] {
  const globalSettings = host.settingsManager.getGlobalSettings();
  const projectSettings = host.settingsManager.getProjectSettings();
  const model = host.session.model;
  return [
    {
      title: "process",
      rows: [
        { label: "application", value: `${APP_NAME} ${VERSION}` },
        { label: "runtime", value: `${process.release.name} ${process.version}` },
        { label: "platform", value: `${process.platform}/${process.arch}` },
        { label: "terminal", value: `${host.ui.terminal.columns}x${host.ui.terminal.rows}` },
        { label: "cwd", value: host.sessionManager.getCwd() },
        { label: "state directory", value: host.runtimeHost.services.agentDir },
      ],
    },
    {
      title: "session",
      rows: [
        { label: "session id", value: host.session.sessionId },
        { label: "session file", value: host.session.sessionFile ?? "ephemeral" },
        { label: "profile", value: host.session.getActiveProfileName() },
        { label: "model", value: model === undefined ? "unset" : `${model.provider}/${model.id}` },
        { label: "thinking level", value: host.session.thinkingLevel },
        { label: "streaming", value: host.session.isStreaming ? "true" : "false" },
        { label: "messages", value: String(host.session.messages.length) },
      ],
    },
    {
      title: "settings",
      rows: [
        { label: "global keys", value: String(Object.keys(globalSettings).length) },
        { label: "project keys", value: String(Object.keys(projectSettings).length) },
        {
          label: "project trusted",
          value: host.settingsManager.isProjectTrusted() ? "true" : "false",
        },
        { label: "debug mode", value: host.settingsManager.getDebugEnabled() ? "true" : "false" },
      ],
    },
    {
      title: "launch flags",
      rows: [
        {
          label: "SYPI_DEBUG",
          value: process.env["SYPI_DEBUG"] ?? "unset",
          detail: "truthy values enable debug mode for this launch",
        },
        {
          label: "SYPI_OFFLINE",
          value: process.env["SYPI_OFFLINE"] ?? "unset",
          detail: "startup network gate",
        },
        {
          label: "SYPI_TIMING",
          value: process.env["SYPI_TIMING"] ?? "unset",
          detail: "startup timing instrumentation; set before launch",
        },
        {
          label: "SYPI_PROFILE",
          value: process.env["SYPI_PROFILE"] ?? "unset",
          detail: "interactive profiler; set before launch",
        },
        {
          label: "SYPI_MOTION",
          value: process.env["SYPI_MOTION"] ?? "unset",
          detail: "motion override",
        },
        {
          label: "NO_MOTION",
          value: process.env["NO_MOTION"] ?? "unset",
          detail: "non-empty values force no motion",
        },
      ],
    },
  ];
}

function writeInteractiveDebugLog(host: InteractiveSettingsHost): string {
  const width = host.ui.terminal.columns;
  const height = host.ui.terminal.rows;
  const allLines = host.ui.render(width);
  const environment = debugEnvironmentRows(process.env);
  const runtime = debugRuntimeSections(host);
  const debugLogPath = getDebugLogPath();
  const debugData = [
    `sypi debug log ${new Date().toISOString()}`,
    `terminal: ${width}x${height}`,
    `rendered lines: ${allLines.length}`,
    "",
    "=== runtime snapshot ===",
    ...runtime.flatMap((section) => [
      `[${section.title}]`,
      ...section.rows.map((row) => `${row.label}: ${row.value}`),
    ]),
    "",
    "=== environment variables (safe view) ===",
    ...environment.map((row) => `${row.name}=${row.displayValue}`),
    "",
    "=== rendered lines with visible widths ===",
    ...allLines.map((line, index) => {
      const escaped = JSON.stringify(line);
      return `[${index}] (w=${visibleWidth(line)}) ${escaped}`;
    }),
    "",
    "=== agent messages (JSONL) ===",
    ...(host.settingsManager.getDebugEnabled()
      ? host.session.messages.map((message) => JSON.stringify(message))
      : ["omitted; enable debug mode to include session messages"]),
    "",
  ].join("\n");

  mkdirSync(dirname(debugLogPath), { recursive: true });
  writeFileSync(debugLogPath, debugData);
  return debugLogPath;
}

/** Own the settings board and its host-owned mutation callbacks. */
export function showInteractiveSettings(
  host: InteractiveSettingsHost,
  settingsDeepLink?: string,
): void {
  let resetIntent: "onboarding" | "defaults" | undefined;
  let loginProvider: string | undefined;
  const controller = openSettingsWorkspace<void>({
    host: {
      custom: <T>(
        factory: OverlayFactory<T>,
        options?: OverlayHostOptions & { overlay?: boolean },
      ) => host.showExtensionCustom<T>(factory, options),
      notify: (message) => host.showWarning(message),
    },
    factory: (_tui, _theme, _keybindings, done) => {
      let settingsClosed = false;
      const closeSettings = (): void => {
        if (settingsClosed) return;
        settingsClosed = true;
        done();
      };
      const clearForReset = (): void => {
        host.ui.terminal.clearScreen();
        host.ui.invalidate();
        host.ui.requestRender(true);
      };
      const usageReader = createRuntimeUsageSnapshotReader({
        agentDir: host.runtimeHost.services.agentDir,
        modelRuntime: host.runtimeHost.services.modelRuntime,
        profile: host.profileOptions(),
      });
      const settingsHttpProxy = host.settingsManager.getHttpProxy();
      const settingsWebSocketConnectTimeoutMs = host.settingsManager.getWebSocketConnectTimeoutMs();
      const settingsShellPath = host.settingsManager.getShellPath();
      const settingsShellCommandPrefix = host.settingsManager.getShellCommandPrefix();
      const settingsNpmCommand = host.settingsManager.getNpmCommand();
      const settingsSessionDir = host.settingsManager.getSessionDir();
      const selector = new SettingsSelectorComponent(
        {
          ...(settingsDeepLink === undefined ? {} : { settingsDeepLink }),
          presentation: {
            currentValue: host.presentationSettingSummary(),
            open: (finish) => host.createPresentationProfileSelector(finish),
          },
          usage: {
            read: usageReader,
            isProviderConfigured: (providerId) =>
              host.session.modelRuntime.hasConfiguredAuth(providerId),
          },
          ...createInteractiveModelSettings(host, (providerId) => {
            loginProvider = providerId;
            closeSettings();
          }),
          autoCompact: host.session.autoCompactionEnabled,
          showImages: host.settingsManager.getShowImages(),
          imageWidthCells: host.settingsManager.getImageWidthCells(),
          autoResizeImages: host.settingsManager.getImageAutoResize(),
          blockImages: host.settingsManager.getBlockImages(),
          enableSkillCommands: host.settingsManager.getEnableSkillCommands(),
          steeringMode: host.session.steeringMode,
          followUpMode: host.session.followUpMode,
          workingIndicator: host.settingsManager.getWorkingIndicator(),
          transport: host.settingsManager.getTransport(),
          httpIdleTimeoutMs: host.settingsManager.getHttpIdleTimeoutMs(),
          thinkingLevel: host.session.thinkingLevel,
          availableThinkingLevels: host.session.getAvailableThinkingLevels(),
          currentTheme:
            resolveThemeSetting(
              host.settingsManager.getThemeSetting(),
              host.themeController.getTerminalTheme(),
            ) ?? DEFAULT_THEME,
          appearance: host.settingsManager.getAppearanceMode(),
          terminalTheme: host.themeController.getTerminalTheme(),
          availableThemes: getAvailableThemes(),
          hideThinkingBlock: host.hideThinkingBlock,
          collapseChangelog: host.settingsManager.getCollapseChangelog(),
          enableInstallTelemetry: host.settingsManager.getEnableInstallTelemetry(),
          treeFilterMode: host.settingsManager.getTreeFilterMode(),
          showHardwareCursor: host.settingsManager.getShowHardwareCursor(),
          showCacheMissNotices: host.settingsManager.getShowCacheMissNotices(),
          defaultProjectTrust: host.settingsManager.getDefaultProjectTrust(),
          editorPaddingX: host.settingsManager.getEditorPaddingX(),
          outputPad: host.settingsManager.getOutputPad(),
          autocompleteMaxVisible: host.settingsManager.getAutocompleteMaxVisible(),
          quietStartup: host.settingsManager.getQuietStartup(),
          updateCheck: host.settingsManager.getUpdateCheckEnabled(),
          clearOnShrink: host.settingsManager.getClearOnShrink(),
          showTerminalProgress: host.settingsManager.getShowTerminalProgress(),
          warnings: host.settingsManager.getWarnings(),
          doubleEscapeAction: host.settingsManager.getDoubleEscapeAction(),
          enableAnalytics: host.settingsManager.getEnableAnalytics(),
          retry: {
            enabled: host.settingsManager.getRetryEnabled(),
            maxRetries: host.settingsManager.getRetrySettings().maxRetries,
            baseDelayMs: host.settingsManager.getRetrySettings().baseDelayMs,
            failoverModels: host.settingsManager.getRetryFailoverModels(),
            providerTimeoutMs: host.settingsManager.getProviderRetrySettings().timeoutMs,
            providerMaxRetries: host.settingsManager.getProviderRetrySettings().maxRetries,
            providerMaxRetryDelayMs:
              host.settingsManager.getProviderRetrySettings().maxRetryDelayMs,
          },
          ...(settingsHttpProxy === undefined ? {} : { httpProxy: settingsHttpProxy }),
          ...(settingsWebSocketConnectTimeoutMs === undefined
            ? {}
            : { websocketConnectTimeoutMs: settingsWebSocketConnectTimeoutMs }),
          externalEditorCommand: host.settingsManager.getExternalEditorCommand(),
          shell: {
            ...(settingsShellPath === undefined ? {} : { shellPath: settingsShellPath }),
            ...(settingsShellCommandPrefix === undefined
              ? {}
              : { shellCommandPrefix: settingsShellCommandPrefix }),
            ...(settingsNpmCommand === undefined
              ? {}
              : { npmCommand: settingsNpmCommand.join(" ") }),
          },
          ...(settingsSessionDir === undefined ? {} : { sessionDir: settingsSessionDir }),
          codeBlockIndent: host.settingsManager.getCodeBlockIndent(),
          thinkingBudgets: host.settingsManager.getThinkingBudgets() ?? {},
          branchSummary: host.settingsManager.getBranchSummarySettings(),
          compactionTokens: {
            reserveTokens: host.settingsManager.getCompactionReserveTokens(),
            keepRecentTokens: host.settingsManager.getCompactionKeepRecentTokens(),
          },
          debug: {
            enabled: host.settingsManager.getDebugEnabled(),
            setEnabled: (enabled) => host.settingsManager.setDebugEnabled(enabled),
            readEnvironment: () => process.env,
            readRuntime: () => debugRuntimeSections(host),
            writeLog: () => writeInteractiveDebugLog(host),
            onNotice: (message, level) => host.showExtensionNotify(message, level),
          },
          profiles: {
            agentDir: host.runtimeHost.services.agentDir,
            activeProfile: () => host.session.getActiveProfileName(),
            currentProfile: () => resolveEffectiveProfile(host.profileOptions()).body,
            onUse: async () => {
              await host.session.reload();
              await host.themeController.applyFromSettings();
            },
            onNotice: (message, level) => host.showExtensionNotify(message, level),
            editor: {
              tui: host.ui,
              keybindings: host.keybindings,
              externalEditorCommand: host.settingsManager.getExternalEditorCommand(),
            },
          },
          configuration: {
            global: () =>
              Object.fromEntries(Object.entries(host.settingsManager.getGlobalSettings())),
            project: () =>
              Object.fromEntries(Object.entries(host.settingsManager.getProjectSettings())),
            projectTrusted: () => host.settingsManager.isProjectTrusted(),
            setGlobal: (settings) => host.settingsManager.replaceGlobalSettings(settings),
            setProject: (settings) => host.settingsManager.replaceProjectSettings(settings),
            editor: {
              tui: host.ui,
              keybindings: host.keybindings,
              externalEditorCommand: host.settingsManager.getExternalEditorCommand(),
            },
            onNotice: (message, level) => host.showExtensionNotify(message, level),
          },
          statusline: createSettingsStatuslineSeam(
            host.runtimeHost.services.agentDir,
            () => host.sessionManager.getCwd(),
            () => host.settingsManager.isProjectTrusted(),
            () => host.statuslineHooks?.refreshSettings?.(),
          ),
          permissions: createSettingsPermissionsSeam(
            host.runtimeHost.services.agentDir,
            () => host.sessionManager.getCwd(),
            () => host.settingsManager.isProjectTrusted(),
            (message, level) => host.showExtensionNotify(message, level),
          ),
          themePackages: {
            packages: () => host.settingsManager.getPackages(),
            install: async (source) => {
              const request = { source, reason: "missing" as const };
              const requirements = { kind: "unknown" as const };
              await host.session.materializeOptionalPackage({
                request,
                requirements,
                acceptance: { type: "accepted", request, requirements },
              });
              await host.session.reload();
              setRegisteredThemes(host.session.resourceLoader.getThemes().themes);
              await host.themeController.applyFromSettings();
            },
            onNotice: (message, level) => host.showExtensionNotify(message, level),
          },
          extensions: {
            installed: host.session.extensionRunner.getExtensionSummaries(),
            packages: () => host.settingsManager.getPackages(),
            setPackages: (packages) => host.settingsManager.setPackages([...packages]),
            tui: host.ui,
            keybindings: host.keybindings,
            externalEditorCommand: host.settingsManager.getExternalEditorCommand(),
            onNotice: (message, level) => host.showExtensionNotify(message, level),
          },
          resources: {
            skills: () => host.settingsManager.getSkillPaths(),
            prompts: () => host.settingsManager.getPromptTemplatePaths(),
            themes: () => host.settingsManager.getThemePaths(),
            setSkills: (paths) => host.settingsManager.setSkillPaths([...paths]),
            setPrompts: (paths) => host.settingsManager.setPromptTemplatePaths([...paths]),
            setThemes: (paths) => host.settingsManager.setThemePaths([...paths]),
            tui: host.ui,
            keybindings: host.keybindings,
            externalEditorCommand: host.settingsManager.getExternalEditorCommand(),
            onNotice: (message, level) => host.showExtensionNotify(message, level),
          },
          tabs: host.session.extensionRunner.getSettingsTabs(),
          contributions: host.session.extensionRunner.getSettingsContributions(),
        },
        {
          onProfilesOpen: () => {},
          onResetOnboarding: () => {
            resetIntent = "onboarding";
            closeSettings();
            clearForReset();
          },
          onResetToDefaults: () => {
            resetIntent = "defaults";
            closeSettings();
            clearForReset();
          },
          onLoginProvider: (providerId) => {
            loginProvider = providerId;
            closeSettings();
          },
          onAutoCompactChange: (enabled) => {
            host.session.setAutoCompactionEnabled(enabled);
          },
          onShowImagesChange: (enabled) => {
            host.settingsManager.setShowImages(enabled);
            for (const child of host.chatContainer.children) {
              if (child instanceof ToolExecutionComponent) {
                child.setShowImages(enabled);
              }
            }
          },
          onImageWidthCellsChange: (width) => {
            host.settingsManager.setImageWidthCells(width);
            for (const child of host.chatContainer.children) {
              if (child instanceof ToolExecutionComponent) {
                child.setImageWidthCells(width);
              }
            }
          },
          onAutoResizeImagesChange: (enabled) => {
            host.settingsManager.setImageAutoResize(enabled);
          },
          onBlockImagesChange: (blocked) => {
            host.settingsManager.setBlockImages(blocked);
          },
          onEnableSkillCommandsChange: (enabled) => {
            host.settingsManager.setEnableSkillCommands(enabled);
            host.setupAutocompleteProvider();
          },
          onSteeringModeChange: (mode) => {
            host.session.setSteeringMode(mode);
          },
          onFollowUpModeChange: (mode) => {
            host.session.setFollowUpMode(mode);
          },
          onWorkingIndicatorChange: (mode) => {
            host.settingsManager.setWorkingIndicator(mode);
          },
          onTransportChange: (transport) => {
            host.settingsManager.setTransport(transport);
            host.session.agent.transport = transport;
          },
          onHttpIdleTimeoutMsChange: (timeoutMs) => {
            host.settingsManager.setHttpIdleTimeoutMs(timeoutMs);
            configureHttpDispatcher(timeoutMs);
            host.showStatus(`HTTP idle timeout: ${formatHttpIdleTimeoutMs(timeoutMs)}`);
          },
          onThinkingLevelChange: (level) => {
            host.session.setPreferredThinkingLevel(level);
            host.updateEditorBorderColor();
          },
          onThemeChange: (themeSetting) => {
            host.settingsManager.setTheme(themeSetting);
            void host.themeController.applyFromSettings();
          },
          onAppearanceChange: (appearance) => {
            host.settingsManager.setAppearanceMode(appearance);
            void host.themeController.applyFromSettings();
          },
          onThemePreview: (themeName) => host.themeController.preview(themeName),
          onHideThinkingBlockChange: (hidden) => {
            host.hideThinkingBlock = hidden;
            host.settingsManager.setHideThinkingBlock(hidden);
            for (const child of host.chatContainer.children) {
              if (child instanceof AssistantMessageComponent) {
                child.setHideThinkingBlock(hidden);
              }
            }
            host.chatContainer.clear();
            host.rebuildChatFromMessages();
          },
          onShowCacheMissNoticesChange: (shown) => {
            host.settingsManager.setShowCacheMissNotices(shown);
            host.rebuildChatFromMessages();
          },
          onCollapseChangelogChange: (collapsed) => {
            host.settingsManager.setCollapseChangelog(collapsed);
          },
          onEnableInstallTelemetryChange: (enabled) => {
            host.settingsManager.setEnableInstallTelemetry(enabled);
          },
          onQuietStartupChange: (enabled) => {
            host.settingsManager.setQuietStartup(enabled);
          },
          onUpdateCheckChange: (enabled) => {
            host.settingsManager.setUpdateCheckEnabled(enabled);
          },
          onDefaultProjectTrustChange: (defaultProjectTrust) => {
            host.settingsManager.setDefaultProjectTrust(defaultProjectTrust);
          },
          onTreeFilterModeChange: (mode) => {
            host.settingsManager.setTreeFilterMode(mode);
          },
          onShowHardwareCursorChange: (enabled) => {
            host.settingsManager.setShowHardwareCursor(enabled);
            host.ui.setShowHardwareCursor(enabled);
          },
          onEditorPaddingXChange: (padding) => {
            host.settingsManager.setEditorPaddingX(padding);
            host.defaultEditor.setPaddingX(padding);
            if (host.editor !== host.defaultEditor && host.editor.setPaddingX !== undefined) {
              host.editor.setPaddingX(padding);
            }
          },
          onOutputPadChange: (padding) => {
            host.settingsManager.setOutputPad(padding);
            host.outputPad = padding;
            if (host.streamingComponent || host.session.isStreaming) {
              for (const child of host.chatContainer.children) {
                if (
                  child instanceof AssistantMessageComponent ||
                  child instanceof CustomMessageComponent ||
                  child instanceof UserMessageComponent
                ) {
                  child.setOutputPad(padding);
                }
              }
              if (host.streamingComponent) {
                host.streamingComponent.setOutputPad(padding);
              }
              host.ui.requestRender();
              return;
            }
            host.rebuildChatFromMessages();
          },
          onAutocompleteMaxVisibleChange: (maxVisible) => {
            host.settingsManager.setAutocompleteMaxVisible(maxVisible);
            host.defaultEditor.setAutocompleteMaxVisible(maxVisible);
            if (
              host.editor !== host.defaultEditor &&
              host.editor.setAutocompleteMaxVisible !== undefined
            ) {
              host.editor.setAutocompleteMaxVisible(maxVisible);
            }
          },
          onClearOnShrinkChange: (enabled) => {
            host.settingsManager.setClearOnShrink(enabled);
            host.ui.setClearOnShrink(enabled);
            if (!enabled && !host.activeStatusIndicator) {
              host.statusContainer.clear();
            }
          },
          onShowTerminalProgressChange: (enabled) => {
            host.settingsManager.setShowTerminalProgress(enabled);
          },
          onWarningsChange: (warnings) => {
            host.settingsManager.setWarnings(warnings);
          },
          onDoubleEscapeActionChange: (action) => {
            host.settingsManager.setDoubleEscapeAction(action);
          },
          onEnableAnalyticsChange: (enabled) => {
            host.settingsManager.setEnableAnalytics(enabled);
          },
          onRetryChange: (next) => {
            host.settingsManager.setRetryEnabled(next.enabled);
            host.settingsManager.setRetryMaxRetries(next.maxRetries);
            host.settingsManager.setRetryBaseDelayMs(next.baseDelayMs);
            host.settingsManager.setRetryFailoverModels(next.failoverModels ?? []);
            host.settingsManager.setProviderRetryTimeoutMs(next.providerTimeoutMs);
            host.settingsManager.setProviderRetryMaxRetries(next.providerMaxRetries);
            host.settingsManager.setProviderRetryMaxRetryDelayMs(next.providerMaxRetryDelayMs);
          },
          onHttpProxyChange: (proxy) => {
            host.settingsManager.setHttpProxy(proxy);
          },
          onWebSocketConnectTimeoutMsChange: (timeoutMs) => {
            host.settingsManager.setWebSocketConnectTimeoutMs(timeoutMs);
          },
          onExternalEditorChange: (command) => {
            host.settingsManager.setExternalEditorCommand(command);
          },
          onShellChange: (next) => {
            host.settingsManager.setShellPath(next.shellPath);
            host.settingsManager.setShellCommandPrefix(next.shellCommandPrefix);
            host.settingsManager.setNpmCommand(
              next.npmCommand === undefined
                ? undefined
                : next.npmCommand.split(/\s+/u).filter(Boolean),
            );
          },
          onSessionDirChange: (dir) => {
            host.settingsManager.setSessionDir(dir);
          },
          onCodeBlockIndentChange: (indent) => {
            host.settingsManager.setCodeBlockIndent(indent);
          },
          onThinkingBudgetsChange: (budgets) => {
            host.settingsManager.setThinkingBudgets(budgets);
          },
          onBranchSummaryChange: (next) => {
            host.settingsManager.setBranchSummarySkipPrompt(next.skipPrompt);
            host.settingsManager.setBranchSummaryReserveTokens(next.reserveTokens);
          },
          onCompactionTokensChange: (next) => {
            host.settingsManager.setCompactionReserveTokens(next.reserveTokens);
            host.settingsManager.setCompactionKeepRecentTokens(next.keepRecentTokens);
          },
          onCancel: () => {
            closeSettings();
          },
        },
      );
      return selector;
    },
    frame: {
      title: "Settings",
      legend: () => ["↑↓ move · enter select · esc close"],
      cancelValue: () => undefined,
      viewport: () => ({ columns: host.ui.terminal.columns, rows: host.ui.terminal.rows }),
    },
  });
  void controller.result
    .then(async () => {
      if (resetIntent !== undefined) await host.startFirstRunSetup(resetIntent);
      else if (loginProvider !== undefined) await host.loginFlow.handleLoginCommand(loginProvider);
      return undefined;
    })
    .catch((error: unknown) => {
      host.showError(error instanceof Error ? error.message : String(error));
    });
}
