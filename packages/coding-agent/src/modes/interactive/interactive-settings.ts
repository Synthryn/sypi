import type { AgentSession } from "../../core/agent-session.ts";
import type { AgentSessionRuntime } from "../../core/agent-session-runtime.ts";
import { configureHttpDispatcher, formatHttpIdleTimeoutMs } from "../../core/http-dispatcher.ts";
import type { KeybindingsManager } from "../../core/keybindings.ts";
import {
  readProfileState,
  readProjectProfileName,
  setProjectProfileName,
  type EffectiveProfileOptions,
} from "../../core/profile.ts";
import type { OverlayFactory, OverlayHostOptions } from "../../core/tui/overlay.ts";
import { openSettingsWorkspace } from "../../core/tui/settings-workspace.ts";
import type { SessionManager } from "../../core/session-manager.ts";
import type { SettingsManager } from "../../core/settings-manager.ts";
import { createRuntimeUsageSnapshotReader } from "../../core/usage-runtime.ts";
import type { StatuslineLiveHooks } from "../../core/statusline-live-hooks.ts";
import type { Container, EditorComponent, TUI } from "@synthryn/sypi-tui";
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
import { copyToClipboardVerified } from "../../utils/clipboard.ts";
import {
  buildSafeDebugReport,
  debugRenderProbe,
  debugRuntimeSections,
  writeInteractiveDebugLog,
} from "./components/settings-debug-runtime.ts";
import {
  debugHealthRows,
  debugProvenanceSections,
  debugTraceRows,
} from "./components/settings-debug-diagnostics.ts";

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
  setToolsExpanded(expanded: boolean): void;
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
  setWorkingVisible(visible: boolean): void;
  renderStartupSurface(): void;
  startFirstRunSetup(intent: "onboarding" | "defaults"): Promise<void>;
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
          showWorkingStatus: host.settingsManager.getShowWorkingStatus(),
          toolExecutionMode: host.session.agent.toolExecution,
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
          toolOutputExpanded: host.settingsManager.getToolOutputExpanded(),
          collapseChangelog: host.settingsManager.getCollapseChangelog(),
          enableInstallTelemetry: host.settingsManager.getEnableInstallTelemetry(),
          enableTelemetry: host.settingsManager.getEnableTelemetry(),
          treeFilterMode: host.settingsManager.getTreeFilterMode(),
          showHardwareCursor: host.settingsManager.getShowHardwareCursor(),
          showCacheMissNotices: host.settingsManager.getShowCacheMissNotices(),
          defaultProjectTrust: host.settingsManager.getDefaultProjectTrust(),
          editorPaddingX: host.settingsManager.getEditorPaddingX(),
          composerPlaceholder: host.settingsManager.getComposerPlaceholder(),
          outputPad: host.settingsManager.getOutputPad(),
          autocompleteMaxVisible: host.settingsManager.getAutocompleteMaxVisible(),
          composerHistoryLimit: host.settingsManager.getComposerHistoryLimit(),
          quietStartup: host.settingsManager.getQuietStartup(),
          updateCheck: host.settingsManager.getUpdateCheckEnabled(),
          showStarInvite: host.settingsManager.getShowStarInvite(),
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
            isEnabled: () => host.settingsManager.getDebugEnabled(),
            setEnabled: (enabled) => host.settingsManager.setDebugEnabled(enabled),
            readEnvironment: () => process.env,
            readRuntime: () => debugRuntimeSections(host),
            readHealth: () => debugHealthRows(host),
            readTrace: () => debugTraceRows(host),
            readProvenance: () => debugProvenanceSections(host),
            readRenderProbe: () => debugRenderProbe(host),
            copySafeReport: () => copyToClipboardVerified(buildSafeDebugReport(host)),
            writeLog: () => writeInteractiveDebugLog(host),
            onNotice: (message, level) => host.showExtensionNotify(message, level),
          },
          profiles: {
            agentDir: host.runtimeHost.services.agentDir,
            activeProfile: () => host.session.getActiveProfileName(),
            globalProfile: () => readProfileState(host.runtimeHost.services.agentDir).activeProfile,
            projectPinnedProfile: () => readProjectProfileName(host.profileOptions()),
            setProjectProfile: (name) => setProjectProfileName(host.profileOptions(), name),
            editor: {
              tui: host.ui,
              keybindings: host.keybindings,
              externalEditorCommand: host.settingsManager.getExternalEditorCommand(),
            },
            onUse: async () => {
              await host.session.reload();
              await host.themeController.applyFromSettings();
            },
            onProfileSettingsChanged: async () => {
              await host.session.reload();
              await host.themeController.applyFromSettings();
            },
            onNotice: (message, level) => host.showExtensionNotify(message, level),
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
            () => host.session.getAllTools().map((tool) => tool.name),
            (reason) => host.session.extensionRunner.clearAuthorityLedger(reason),
            () => host.session.refreshProfileTools(),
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
          onShowWorkingStatusChange: (shown) => {
            host.settingsManager.setShowWorkingStatus(shown);
            host.setWorkingVisible(shown);
          },
          onToolExecutionModeChange: (mode) => {
            host.settingsManager.setToolExecutionMode(mode);
            host.session.agent.toolExecution = mode;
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
          onToolOutputExpandedChange: (expanded) => {
            host.settingsManager.setToolOutputExpanded(expanded);
            host.setToolsExpanded(expanded);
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
          onEnableTelemetryChange: (enabled) => {
            host.settingsManager.setEnableTelemetry(enabled);
          },
          onQuietStartupChange: (enabled) => {
            host.settingsManager.setQuietStartup(enabled);
          },
          onUpdateCheckChange: (enabled) => {
            host.settingsManager.setUpdateCheckEnabled(enabled);
          },
          onShowStarInviteChange: (enabled) => {
            host.settingsManager.setShowStarInvite(enabled);
            host.renderStartupSurface();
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
          onComposerPlaceholderChange: (placeholder) => {
            host.settingsManager.setComposerPlaceholder(placeholder);
            host.defaultEditor.setPlaceholder(host.settingsManager.getComposerPlaceholder());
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
          onComposerHistoryLimitChange: (limit) => {
            host.settingsManager.setComposerHistoryLimit(limit);
            host.defaultEditor.setHistoryLimit(limit);
            if (host.editor !== host.defaultEditor) {
              host.editor.setHistoryLimit?.(limit);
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
      legend: () => ["↑↓/wheel move · enter/click select · esc close"],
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
