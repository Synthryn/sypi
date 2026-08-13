import { getAgentDir } from "../config.ts";
import { normalizePath } from "../utils/paths.ts";
import { isAppearanceMode } from "./appearance.ts";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS } from "./http-dispatcher.ts";
import type { ScopedSettingsReader } from "./profile.ts";
import {
  FileSettingsStorage,
  InMemorySettingsStorage,
  type SettingsStorage,
} from "./settings-storage.ts";
import {
  SettingsManagerStorage,
  loadSettingsManagerStorage,
  type SettingsManagerStorageOptions,
} from "./settings-manager-storage.ts";
import {
  getFirstRunRepairError,
  hasMalformedFirstRunCompletion,
  parseTimeoutSetting,
  validateFirstRunCompletionTimestamp,
  validateFirstRunModelSelection,
  validateFirstRunTheme,
} from "./settings-manager-validation.ts";
import { getDiscoverySettings } from "./settings-discovery.ts";
import { motionLevel } from "./tui/motion.ts";
import {
  createCompletedFirstRunReceipt,
  createFirstRunAnswers,
  createSkippedFirstRunReceipt,
  firstRunModelSelectionFromSettings,
  type FirstRunCompletion,
  type FirstRunDefaults,
  type FirstRunModelSelection,
  type FirstRunState,
} from "./first-run.ts";
import { migrateSettings } from "./settings-migrations.ts";
import {
  DEFAULT_COMPOSER_PLACEHOLDER,
  normalizeComposerPlaceholder,
} from "./composer-placeholder.ts";

import type {
  AppearanceMode,
  DefaultProjectTrust,
  DiscoverySettings,
  MotionLevel,
  PackageSource,
  ProviderRetrySettings,
  Settings,
  ThinkingBudgetsSettings,
  ThinkingLevel,
  ToolExecutionMode,
  TransportSetting,
  WarningSettings,
} from "./settings-types.ts";

export interface SettingsManagerCreateOptions {
  projectTrusted?: boolean;
  scopedSettingsReader?: ScopedSettingsReader;
}

export class SettingsManager extends SettingsManagerStorage {
  private constructor(options: SettingsManagerStorageOptions) {
    super(options);
  }

  /** Create a SettingsManager that loads from files */
  static create(
    cwd: string,
    agentDir: string = getAgentDir(),
    options: SettingsManagerCreateOptions = {},
  ): SettingsManager {
    const storage = new FileSettingsStorage(cwd, agentDir);
    return SettingsManager.fromStorage(storage, options);
  }

  /** Create a SettingsManager from an arbitrary storage backend */
  static fromStorage(
    storage: SettingsStorage,
    options: SettingsManagerCreateOptions = {},
  ): SettingsManager {
    const projectTrusted = options.projectTrusted ?? true;
    const profileSettings = options.scopedSettingsReader?.("settings");
    const profileTheme = profileSettings?.["theme"];
    const firstRunDefaults: FirstRunDefaults =
      typeof profileTheme === "string"
        ? { theme: profileTheme, shareAnalytics: false }
        : { shareAnalytics: false };
    return new SettingsManager(
      loadSettingsManagerStorage(storage, projectTrusted, firstRunDefaults),
    );
  }

  /** Create an in-memory SettingsManager (no file I/O) */
  static inMemory(
    settings: Partial<Settings> = {},
    options: SettingsManagerCreateOptions = {},
  ): SettingsManager {
    const storage = new InMemorySettingsStorage();
    const initialSettings = migrateSettings(structuredClone(settings) as Record<string, unknown>);
    storage.withLock("global", () => JSON.stringify(initialSettings, null, 2));
    return SettingsManager.fromStorage(storage, options);
  }

  getLastChangelogVersion(): string | undefined {
    return this.settings.lastChangelogVersion;
  }

  setLastChangelogVersion(version: string): void {
    this.globalSettings.lastChangelogVersion = version;
    this.markModified("lastChangelogVersion");
    this.save();
  }

  getSessionDir(): string | undefined {
    const sessionDir = this.settings.sessionDir;
    return sessionDir ? normalizePath(sessionDir) : sessionDir;
  }

  setSessionDir(dir: string | undefined): void {
    if (dir === undefined || dir.trim() === "") {
      delete this.globalSettings.sessionDir;
    } else {
      this.globalSettings.sessionDir = dir.trim();
    }
    this.markModified("sessionDir");
    this.save();
  }

  getDefaultProvider(): string | undefined {
    return this.settings.defaultProvider;
  }

  getDefaultModel(): string | undefined {
    return this.settings.defaultModel;
  }

  setDefaultProvider(provider: string): void {
    this.globalSettings.defaultProvider = provider;
    this.markModified("defaultProvider");
    this.save();
  }

  setDefaultModel(modelId: string): void {
    this.globalSettings.defaultModel = modelId;
    this.markModified("defaultModel");
    this.save();
  }

  setDefaultModelAndProvider(provider: string, modelId: string): void {
    this.globalSettings.defaultProvider = provider;
    this.globalSettings.defaultModel = modelId;
    this.markModified("defaultProvider");
    this.markModified("defaultModel");
    this.save();
  }

  getSteeringMode(): "all" | "one-at-a-time" {
    return this.settings.steeringMode || "one-at-a-time";
  }

  setSteeringMode(mode: "all" | "one-at-a-time"): void {
    this.globalSettings.steeringMode = mode;
    this.markModified("steeringMode");
    this.save();
  }

  getFollowUpMode(): "all" | "one-at-a-time" {
    return this.settings.followUpMode || "one-at-a-time";
  }

  setFollowUpMode(mode: "all" | "one-at-a-time"): void {
    this.globalSettings.followUpMode = mode;
    this.markModified("followUpMode");
    this.save();
  }

  getToolExecutionMode(): ToolExecutionMode {
    const value = this.settings.toolExecution;
    return value === "sequential" || value === "parallel" ? value : "parallel";
  }

  setToolExecutionMode(mode: ToolExecutionMode): void {
    this.globalSettings.toolExecution = mode;
    this.markModified("toolExecution");
    this.save();
  }

  getWorkingIndicator(): "derived" | "model-intent" {
    return this.settings.workingIndicator || "derived";
  }

  setWorkingIndicator(mode: "derived" | "model-intent"): void {
    this.globalSettings.workingIndicator = mode;
    this.markModified("workingIndicator");
    this.save();
  }

  getShowWorkingStatus(): boolean {
    return typeof this.settings.showWorkingStatus === "boolean"
      ? this.settings.showWorkingStatus
      : true;
  }

  setShowWorkingStatus(show: boolean): void {
    this.globalSettings.showWorkingStatus = show;
    this.markModified("showWorkingStatus");
    this.save();
  }

  getThemeSetting(): string | undefined {
    const value = this.settings["theme"];
    if (typeof value === "string") return value;
    return undefined;
  }

  /** A slash means a legacy paired theme setting, which the dark resolver collapses. */
  getTheme(): string | undefined {
    const theme = this.getThemeSetting();
    return theme?.includes("/") ? undefined : theme;
  }

  getMotionLevel(
    environment: Readonly<Record<string, string | undefined>> = process.env,
  ): MotionLevel {
    return motionLevel(this.settings.ui?.motion, environment);
  }

  setMotionLevel(level: MotionLevel): void {
    this.globalSettings.ui = { ...this.globalSettings.ui, motion: level };
    this.markModified("ui", "motion");
    this.save();
  }

  setTheme(theme: string): void {
    this.globalSettings.theme = theme;
    this.markModified("theme");
    this.save();
  }

  getAppearanceMode(): AppearanceMode {
    const value = this.settings.ui?.appearance;
    return isAppearanceMode(value) ? value : "dark";
  }

  setAppearanceMode(appearance: AppearanceMode): void {
    this.globalSettings.ui = { ...this.globalSettings.ui, appearance };
    this.markModified("ui", "appearance");
    this.save();
  }

  getDefaultThinkingLevel(): ThinkingLevel | undefined {
    return this.settings.defaultThinkingLevel;
  }

  setDefaultThinkingLevel(level: ThinkingLevel): void {
    this.globalSettings.defaultThinkingLevel = level;
    this.markModified("defaultThinkingLevel");
    this.save();
  }

  getTransport(): TransportSetting {
    return this.settings["transport"] ?? "auto";
  }

  setTransport(transport: TransportSetting): void {
    this.globalSettings.transport = transport;
    this.markModified("transport");
    this.save();
  }

  getCompactionEnabled(): boolean {
    return this.settings.compaction?.enabled ?? true;
  }

  setCompactionEnabled(enabled: boolean): void {
    if (!this.globalSettings.compaction) {
      this.globalSettings.compaction = {};
    }
    this.globalSettings.compaction.enabled = enabled;
    this.markModified("compaction", "enabled");
    this.save();
  }

  getCompactionReserveTokens(): number {
    return this.settings.compaction?.reserveTokens ?? 16384;
  }

  getCompactionKeepRecentTokens(): number {
    return this.settings.compaction?.keepRecentTokens ?? 20000;
  }

  getCompactionSettings(): { enabled: boolean; reserveTokens: number; keepRecentTokens: number } {
    return {
      enabled: this.getCompactionEnabled(),
      reserveTokens: this.getCompactionReserveTokens(),
      keepRecentTokens: this.getCompactionKeepRecentTokens(),
    };
  }

  setCompactionReserveTokens(reserveTokens: number): void {
    if (!this.globalSettings.compaction) {
      this.globalSettings.compaction = {};
    }
    this.globalSettings.compaction.reserveTokens = Math.max(0, Math.floor(reserveTokens));
    this.markModified("compaction", "reserveTokens");
    this.save();
  }

  setCompactionKeepRecentTokens(keepRecentTokens: number): void {
    if (!this.globalSettings.compaction) {
      this.globalSettings.compaction = {};
    }
    this.globalSettings.compaction.keepRecentTokens = Math.max(0, Math.floor(keepRecentTokens));
    this.markModified("compaction", "keepRecentTokens");
    this.save();
  }

  getBranchSummarySettings(): { reserveTokens: number; skipPrompt: boolean } {
    return {
      reserveTokens: this.settings.branchSummary?.reserveTokens ?? 16384,
      skipPrompt: this.settings.branchSummary?.skipPrompt ?? false,
    };
  }

  getBranchSummarySkipPrompt(): boolean {
    return this.settings.branchSummary?.skipPrompt ?? false;
  }

  setBranchSummarySkipPrompt(skip: boolean): void {
    if (!this.globalSettings.branchSummary) {
      this.globalSettings.branchSummary = {};
    }
    this.globalSettings.branchSummary.skipPrompt = skip;
    this.markModified("branchSummary", "skipPrompt");
    this.save();
  }

  setBranchSummaryReserveTokens(reserveTokens: number): void {
    if (!this.globalSettings.branchSummary) {
      this.globalSettings.branchSummary = {};
    }
    this.globalSettings.branchSummary.reserveTokens = Math.max(0, Math.floor(reserveTokens));
    this.markModified("branchSummary", "reserveTokens");
    this.save();
  }

  getRetryEnabled(): boolean {
    return this.settings["retry"]?.enabled ?? true;
  }

  setRetryEnabled(enabled: boolean): void {
    if (!this.globalSettings.retry) {
      this.globalSettings.retry = {};
    }
    this.globalSettings.retry.enabled = enabled;
    this.markModified("retry", "enabled");
    this.save();
  }

  setRetryMaxRetries(maxRetries: number): void {
    if (!this.globalSettings.retry) {
      this.globalSettings.retry = {};
    }
    this.globalSettings.retry.maxRetries = Math.max(0, Math.floor(maxRetries));
    this.markModified("retry", "maxRetries");
    this.save();
  }

  setRetryBaseDelayMs(baseDelayMs: number): void {
    if (!this.globalSettings.retry) {
      this.globalSettings.retry = {};
    }
    this.globalSettings.retry.baseDelayMs = Math.max(0, Math.floor(baseDelayMs));
    this.markModified("retry", "baseDelayMs");
    this.save();
  }

  getRetryFailoverModels(): string[] {
    const configured: unknown = this.settings.retry?.failoverModels;
    if (!Array.isArray(configured)) return [];
    return configured
      .filter((reference): reference is string => typeof reference === "string")
      .map((reference) => reference.trim())
      .filter((reference) => reference.length > 0);
  }

  setRetryFailoverModels(modelReferences: readonly string[]): void {
    if (!this.globalSettings.retry) {
      this.globalSettings.retry = {};
    }
    const references = [...new Set(modelReferences.map((reference) => reference.trim()))].filter(
      (reference) => reference.length > 0,
    );
    if (references.length === 0) {
      delete this.globalSettings.retry.failoverModels;
    } else {
      this.globalSettings.retry.failoverModels = references;
    }
    this.markModified("retry", "failoverModels");
    this.save();
  }

  setProviderRetryTimeoutMs(timeoutMs: number | undefined): void {
    this.updateProviderRetry((provider) => {
      if (timeoutMs === undefined) {
        delete provider.timeoutMs;
      } else {
        provider.timeoutMs = Math.max(0, Math.floor(timeoutMs));
      }
    });
  }

  setProviderRetryMaxRetries(maxRetries: number | undefined): void {
    this.updateProviderRetry((provider) => {
      if (maxRetries === undefined) {
        delete provider.maxRetries;
      } else {
        provider.maxRetries = Math.max(0, Math.floor(maxRetries));
      }
    });
  }

  setProviderRetryMaxRetryDelayMs(maxRetryDelayMs: number): void {
    this.updateProviderRetry((provider) => {
      provider.maxRetryDelayMs = Math.max(0, Math.floor(maxRetryDelayMs));
    });
  }

  private updateProviderRetry(update: (provider: ProviderRetrySettings) => void): void {
    if (!this.globalSettings.retry) {
      this.globalSettings.retry = {};
    }
    if (!this.globalSettings.retry.provider) {
      this.globalSettings.retry.provider = {};
    }
    update(this.globalSettings.retry.provider);
    this.markModified("retry", "provider");
    this.save();
  }

  getRetrySettings(): { enabled: boolean; maxRetries: number; baseDelayMs: number } {
    return {
      enabled: this.getRetryEnabled(),
      maxRetries: this.settings["retry"]?.maxRetries ?? 3,
      baseDelayMs: this.settings["retry"]?.baseDelayMs ?? 2000,
    };
  }

  getHttpIdleTimeoutMs(): number {
    return (
      parseTimeoutSetting(this.settings.httpIdleTimeoutMs, "httpIdleTimeoutMs") ??
      DEFAULT_HTTP_IDLE_TIMEOUT_MS
    );
  }

  setHttpIdleTimeoutMs(timeoutMs: number): void {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new Error(`settings: invalid httpIdleTimeoutMs - ${String(timeoutMs)}`);
    }
    this.globalSettings.httpIdleTimeoutMs = Math.floor(timeoutMs);
    this.markModified("httpIdleTimeoutMs");
    this.save();
  }

  getProviderRetrySettings(): { timeoutMs?: number; maxRetries?: number; maxRetryDelayMs: number } {
    const provider = this.settings["retry"]?.provider;
    return {
      ...(provider?.timeoutMs === undefined ? {} : { timeoutMs: provider.timeoutMs }),
      ...(provider?.maxRetries === undefined ? {} : { maxRetries: provider.maxRetries }),
      maxRetryDelayMs: provider?.maxRetryDelayMs ?? 60000,
    };
  }

  getWebSocketConnectTimeoutMs(): number | undefined {
    return parseTimeoutSetting(
      this.settings.websocketConnectTimeoutMs,
      "websocketConnectTimeoutMs",
    );
  }

  setWebSocketConnectTimeoutMs(timeoutMs: number): void {
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
      throw new Error(`settings: invalid websocketConnectTimeoutMs - ${String(timeoutMs)}`);
    }
    this.globalSettings.websocketConnectTimeoutMs = Math.floor(timeoutMs);
    this.markModified("websocketConnectTimeoutMs");
    this.save();
  }

  getHttpProxy(): string | undefined {
    return this.settings.httpProxy;
  }

  setHttpProxy(proxy: string | undefined): void {
    if (proxy === undefined || proxy.trim() === "") {
      delete this.globalSettings.httpProxy;
    } else {
      this.globalSettings.httpProxy = proxy.trim();
    }
    this.markModified("httpProxy");
    this.save();
  }

  getHideThinkingBlock(): boolean {
    return this.settings.hideThinkingBlock ?? false;
  }

  getToolOutputExpanded(): boolean {
    const value: unknown = this.settings.toolOutputExpanded;
    return typeof value === "boolean" ? value : false;
  }

  getShowCacheMissNotices(): boolean {
    return this.settings.showCacheMissNotices ?? false;
  }

  getExternalEditorCommand(): string {
    const configuredEditor = this.settings.externalEditor;
    if (typeof configuredEditor === "string" && configuredEditor.trim() !== "") {
      return configuredEditor;
    }
    const environmentEditor = process.env["VISUAL"] || process.env["EDITOR"];
    if (environmentEditor) {
      return environmentEditor;
    }
    return process.platform === "win32" ? "notepad" : "nano";
  }

  getExternalEditorCommandSetting(): string | undefined {
    return this.settings.externalEditor;
  }

  setExternalEditorCommand(command: string | undefined): void {
    if (command === undefined || command.trim() === "") {
      delete this.globalSettings.externalEditor;
    } else {
      this.globalSettings.externalEditor = command.trim();
    }
    this.markModified("externalEditor");
    this.save();
  }

  setHideThinkingBlock(hide: boolean): void {
    this.globalSettings.hideThinkingBlock = hide;
    this.markModified("hideThinkingBlock");
    this.save();
  }

  setToolOutputExpanded(expanded: boolean): void {
    this.globalSettings.toolOutputExpanded = expanded;
    this.markModified("toolOutputExpanded");
    this.save();
  }

  setShowCacheMissNotices(show: boolean): void {
    this.globalSettings.showCacheMissNotices = show;
    this.markModified("showCacheMissNotices");
    this.save();
  }

  getShellPath(): string | undefined {
    const shellPath = this.settings.shellPath;
    return shellPath ? normalizePath(shellPath) : shellPath;
  }

  setShellPath(path: string | undefined): void {
    if (path === undefined) delete this.globalSettings.shellPath;
    else this.globalSettings.shellPath = path;
    this.markModified("shellPath");
    this.save();
  }

  getQuietStartup(): boolean {
    return this.settings.quietStartup ?? false;
  }

  setQuietStartup(quiet: boolean): void {
    this.globalSettings.quietStartup = quiet;
    this.markModified("quietStartup");
    this.save();
  }

  getUpdateCheckEnabled(): boolean {
    return this.settings.updateCheck ?? true;
  }

  setUpdateCheckEnabled(enabled: boolean): void {
    this.globalSettings.updateCheck = enabled;
    this.markModified("updateCheck");
    this.save();
  }

  getShowStarInvite(): boolean {
    return typeof this.settings.showStarInvite === "boolean" ? this.settings.showStarInvite : true;
  }

  setShowStarInvite(enabled: boolean): void {
    this.globalSettings.showStarInvite = enabled;
    this.markModified("showStarInvite");
    this.save();
  }

  getDefaultProjectTrust(): DefaultProjectTrust {
    const value = this.globalSettings.defaultProjectTrust;
    return value === "always" || value === "never" || value === "ask" ? value : "ask";
  }

  setDefaultProjectTrust(defaultProjectTrust: DefaultProjectTrust): void {
    this.globalSettings.defaultProjectTrust = defaultProjectTrust;
    this.markModified("defaultProjectTrust");
    this.save();
  }

  getShellCommandPrefix(): string | undefined {
    return this.settings.shellCommandPrefix;
  }

  setShellCommandPrefix(prefix: string | undefined): void {
    if (prefix === undefined) delete this.globalSettings.shellCommandPrefix;
    else this.globalSettings.shellCommandPrefix = prefix;
    this.markModified("shellCommandPrefix");
    this.save();
  }

  getNpmCommand(): string[] | undefined {
    return this.settings.npmCommand ? [...this.settings.npmCommand] : undefined;
  }

  setNpmCommand(command: string[] | undefined): void {
    if (command === undefined) delete this.globalSettings.npmCommand;
    else this.globalSettings.npmCommand = [...command];
    this.markModified("npmCommand");
    this.save();
  }

  getCollapseChangelog(): boolean {
    return this.settings.collapseChangelog ?? false;
  }

  setCollapseChangelog(collapse: boolean): void {
    this.globalSettings.collapseChangelog = collapse;
    this.markModified("collapseChangelog");
    this.save();
  }

  getEnableInstallTelemetry(): boolean {
    return this.settings.enableInstallTelemetry ?? false;
  }

  setEnableInstallTelemetry(enabled: boolean): void {
    this.globalSettings.enableInstallTelemetry = enabled;
    this.markModified("enableInstallTelemetry");
    this.save();
  }

  getEnableTelemetry(): boolean {
    return this.settings.enableTelemetry === true;
  }

  setEnableTelemetry(enabled: boolean): void {
    this.globalSettings.enableTelemetry = enabled;
    this.markModified("enableTelemetry");
    this.save();
  }

  getEnableAnalytics(): boolean {
    return this.settings["enableAnalytics"] ?? false;
  }

  getDebugEnabled(
    environment: Readonly<Record<string, string | undefined>> = process.env,
  ): boolean {
    const flag = environment["SYPI_DEBUG"]?.trim().toLowerCase();
    if (flag === "1" || flag === "true" || flag === "yes" || flag === "on") return true;
    return this.settings.debug ?? false;
  }

  setDebugEnabled(enabled: boolean): void {
    this.globalSettings.debug = enabled;
    this.markModified("debug");
    this.save();
  }

  getFirstRunCompletion(): FirstRunCompletion | undefined {
    if (getFirstRunRepairError(this.globalSettings, this.globalSettingsLoadError)) return undefined;
    const completion = this.globalSettings.firstRun;
    if (completion === undefined) return undefined;
    return structuredClone(completion);
  }

  getFirstRunState(): FirstRunState {
    const repairError = getFirstRunRepairError(this.globalSettings, this.globalSettingsLoadError);
    if (repairError) return { status: "repair", error: repairError };
    const completion = this.getFirstRunCompletion();
    return completion
      ? { status: "complete", completion }
      : { status: "pending", defaults: { ...this.firstRunDefaults } };
  }

  /** Set the analytics opt-in preference without creating an install identifier. */
  setEnableAnalytics(enabled: boolean): void {
    this.globalSettings.enableAnalytics = enabled;
    this.markModified("enableAnalytics");
    this.save();
  }

  /** Persist accepted first-run answers through one global settings write. */
  completeFirstRun(
    theme: string,
    shareAnalytics: boolean,
    completedAt: number,
    modelSelection?: FirstRunModelSelection,
  ): void {
    const repairError = getFirstRunRepairError(this.globalSettings, this.globalSettingsLoadError);
    if (repairError) throw repairError;
    validateFirstRunCompletionTimestamp(completedAt);
    validateFirstRunTheme(theme);
    validateFirstRunModelSelection(modelSelection);
    this.globalSettings.theme = theme;
    this.markModified("theme");
    this.globalSettings.enableAnalytics = shareAnalytics;
    this.markModified("enableAnalytics");
    if (modelSelection !== undefined) {
      this.globalSettings.defaultProvider = modelSelection.provider;
      this.globalSettings.defaultModel = modelSelection.model;
      this.markModified("defaultProvider");
      this.markModified("defaultModel");
    }
    this.globalSettings.firstRun = createCompletedFirstRunReceipt(
      completedAt,
      createFirstRunAnswers(theme, shareAnalytics, modelSelection),
    );
    this.markModified("firstRun");
    this.save();
  }

  skipFirstRun(completedAt: number): void {
    const repairError = getFirstRunRepairError(this.globalSettings, this.globalSettingsLoadError);
    if (repairError) throw repairError;
    validateFirstRunCompletionTimestamp(completedAt);
    this.globalSettings.firstRun = createSkippedFirstRunReceipt(completedAt);
    this.markModified("firstRun");
    this.save();
  }

  /**
   * Clear the persisted first-run receipt so the next launch replays
   * onboarding. Every other global setting stays untouched.
   */
  resetFirstRun(): void {
    delete this.globalSettings.firstRun;
    this.firstRunRepairSnapshot = undefined;
    this.markModified("firstRun");
    this.save();
  }

  async repairFirstRun(
    recoveredSettings: Settings,
    theme: string,
    shareAnalytics: boolean,
    completedAt: number,
  ): Promise<void> {
    validateFirstRunCompletionTimestamp(completedAt);
    await this.writeQueue;
    if (!getFirstRunRepairError(this.globalSettings, this.globalSettingsLoadError)) {
      throw new Error("settings: global settings no longer require repair");
    }

    let repaired: Settings | undefined;
    this.storage.withLock("global", (current) => {
      if (current === undefined || current !== this.firstRunRepairSnapshot) {
        throw new Error("settings: global settings changed; reload before repair");
      }
      let currentSettings: Settings | undefined;
      try {
        currentSettings = migrateSettings(JSON.parse(current) as Record<string, unknown>);
      } catch {
        currentSettings = undefined;
      }
      if (currentSettings && !hasMalformedFirstRunCompletion(currentSettings)) {
        throw new Error("settings: global settings changed; reload before repair");
      }

      repaired = structuredClone(currentSettings ?? recoveredSettings);
      repaired.theme = theme;
      repaired.enableAnalytics = shareAnalytics;
      repaired.firstRun = createCompletedFirstRunReceipt(
        completedAt,
        createFirstRunAnswers(theme, shareAnalytics, firstRunModelSelectionFromSettings(repaired)),
      );
      return JSON.stringify(repaired, null, 2);
    });
    if (!repaired) throw new Error("settings: repair did not produce global settings");

    this.globalSettings = repaired;
    this.globalSettingsLoadError = null;
    this.firstRunRepairSnapshot = undefined;
    this.modifiedFields.clear();
    this.modifiedNestedFields.clear();
    this.refreshMergedSettings();
  }

  getPackages(): PackageSource[] {
    return [...(this.settings["packages"] ?? [])];
  }

  setPackages(packages: PackageSource[]): void {
    this.globalSettings.packages = packages;
    this.markModified("packages");
    this.save();
  }

  setProjectPackages(packages: PackageSource[]): void {
    this.updateProjectSettings("packages", (settings) => {
      settings["packages"] = packages;
    });
  }

  getSkillPaths(): string[] {
    return [...(this.settings["skills"] ?? [])];
  }

  setSkillPaths(paths: string[]): void {
    this.globalSettings.skills = paths;
    this.markModified("skills");
    this.save();
  }

  setProjectSkillPaths(paths: string[]): void {
    this.updateProjectSettings("skills", (settings) => {
      settings["skills"] = paths;
    });
  }

  getPromptTemplatePaths(): string[] {
    return [...(this.settings.prompts ?? [])];
  }

  setPromptTemplatePaths(paths: string[]): void {
    this.globalSettings.prompts = paths;
    this.markModified("prompts");
    this.save();
  }

  setProjectPromptTemplatePaths(paths: string[]): void {
    this.updateProjectSettings("prompts", (settings) => {
      settings.prompts = paths;
    });
  }

  getThemePaths(): string[] {
    return [...(this.settings.themes ?? [])];
  }

  setThemePaths(paths: string[]): void {
    this.globalSettings.themes = paths;
    this.markModified("themes");
    this.save();
  }

  setProjectThemePaths(paths: string[]): void {
    this.updateProjectSettings("themes", (settings) => {
      settings.themes = paths;
    });
  }

  getEnableSkillCommands(): boolean {
    return this.settings["enableSkillCommands"] ?? true;
  }

  setEnableSkillCommands(enabled: boolean): void {
    this.globalSettings.enableSkillCommands = enabled;
    this.markModified("enableSkillCommands");
    this.save();
  }

  getThinkingBudgets(): ThinkingBudgetsSettings | undefined {
    return this.settings.thinkingBudgets;
  }

  setThinkingBudgets(budgets: ThinkingBudgetsSettings): void {
    this.globalSettings.thinkingBudgets = budgets;
    this.markModified("thinkingBudgets");
    this.save();
  }

  getShowImages(): boolean {
    return this.settings.terminal?.showImages ?? true;
  }

  setShowImages(show: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.showImages = show;
    this.markModified("terminal", "showImages");
    this.save();
  }

  getImageWidthCells(): number {
    const width = this.settings.terminal?.imageWidthCells;
    if (typeof width !== "number" || !Number.isFinite(width)) {
      return 60;
    }
    return Math.max(1, Math.floor(width));
  }

  setImageWidthCells(width: number): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.imageWidthCells = Math.max(1, Math.floor(width));
    this.markModified("terminal", "imageWidthCells");
    this.save();
  }

  getClearOnShrink(): boolean {
    // Settings takes precedence, then env var, then default false
    if (this.settings.terminal?.clearOnShrink !== undefined) {
      return this.settings.terminal.clearOnShrink;
    }
    return process.env["SYPI_CLEAR_ON_SHRINK"] === "1";
  }

  setClearOnShrink(enabled: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.clearOnShrink = enabled;
    this.markModified("terminal", "clearOnShrink");
    this.save();
  }

  getShowTerminalProgress(): boolean {
    return this.settings.terminal?.showTerminalProgress ?? false;
  }

  setShowTerminalProgress(enabled: boolean): void {
    if (!this.globalSettings.terminal) {
      this.globalSettings.terminal = {};
    }
    this.globalSettings.terminal.showTerminalProgress = enabled;
    this.markModified("terminal", "showTerminalProgress");
    this.save();
  }

  getImageAutoResize(): boolean {
    return this.settings.images?.autoResize ?? true;
  }

  setImageAutoResize(enabled: boolean): void {
    if (!this.globalSettings.images) {
      this.globalSettings.images = {};
    }
    this.globalSettings.images.autoResize = enabled;
    this.markModified("images", "autoResize");
    this.save();
  }

  getBlockImages(): boolean {
    return this.settings.images?.blockImages ?? false;
  }

  setBlockImages(blocked: boolean): void {
    if (!this.globalSettings.images) {
      this.globalSettings.images = {};
    }
    this.globalSettings.images.blockImages = blocked;
    this.markModified("images", "blockImages");
    this.save();
  }

  getDoubleEscapeAction(): "fork" | "tree" | "none" {
    return this.settings.doubleEscapeAction ?? "tree";
  }

  setDoubleEscapeAction(action: "fork" | "tree" | "none"): void {
    this.globalSettings.doubleEscapeAction = action;
    this.markModified("doubleEscapeAction");
    this.save();
  }

  getTreeFilterMode(): "default" | "no-tools" | "user-only" | "labeled-only" | "all" {
    const mode = this.settings.treeFilterMode;
    const valid = ["default", "no-tools", "user-only", "labeled-only", "all"];
    return mode && valid.includes(mode) ? mode : "default";
  }

  setTreeFilterMode(mode: "default" | "no-tools" | "user-only" | "labeled-only" | "all"): void {
    this.globalSettings.treeFilterMode = mode;
    this.markModified("treeFilterMode");
    this.save();
  }

  getShowHardwareCursor(): boolean {
    return this.settings.showHardwareCursor ?? process.env["SYPI_HARDWARE_CURSOR"] === "1";
  }

  setShowHardwareCursor(enabled: boolean): void {
    this.globalSettings.showHardwareCursor = enabled;
    this.markModified("showHardwareCursor");
    this.save();
  }

  getEditorPaddingX(): number {
    return this.settings.editorPaddingX ?? 0;
  }

  setEditorPaddingX(padding: number): void {
    this.globalSettings.editorPaddingX = Math.max(0, Math.min(3, Math.floor(padding)));
    this.markModified("editorPaddingX");
    this.save();
  }

  getComposerPlaceholder(): string {
    return (
      normalizeComposerPlaceholder(this.settings.composerPlaceholder) ??
      DEFAULT_COMPOSER_PLACEHOLDER
    );
  }

  setComposerPlaceholder(placeholder: string | undefined): void {
    const normalized = normalizeComposerPlaceholder(placeholder);
    if (normalized === undefined) {
      delete this.globalSettings.composerPlaceholder;
    } else {
      this.globalSettings.composerPlaceholder = normalized;
    }
    this.markModified("composerPlaceholder");
    this.save();
  }

  getOutputPad(): 0 | 1 {
    return this.settings.outputPad === 0 ? 0 : 1;
  }

  setOutputPad(padding: 0 | 1): void {
    this.globalSettings.outputPad = padding;
    this.markModified("outputPad");
    this.save();
  }

  getAutocompleteMaxVisible(): number {
    return this.settings.autocompleteMaxVisible ?? 5;
  }

  setAutocompleteMaxVisible(maxVisible: number): void {
    this.globalSettings.autocompleteMaxVisible = Math.max(3, Math.min(20, Math.floor(maxVisible)));
    this.markModified("autocompleteMaxVisible");
    this.save();
  }

  getComposerHistoryLimit(): number {
    const limit = this.settings.composerHistoryLimit;
    if (typeof limit !== "number" || !Number.isFinite(limit)) return 100;
    return Math.max(0, Math.min(500, Math.floor(limit)));
  }

  setComposerHistoryLimit(limit: number): void {
    this.globalSettings.composerHistoryLimit =
      typeof limit === "number" && Number.isFinite(limit)
        ? Math.max(0, Math.min(500, Math.floor(limit)))
        : 100;
    this.markModified("composerHistoryLimit");
    this.save();
  }

  getCodeBlockIndent(): string {
    return this.settings.markdown?.codeBlockIndent ?? "  ";
  }

  setCodeBlockIndent(indent: string): void {
    if (!this.globalSettings.markdown) {
      this.globalSettings.markdown = {};
    }
    this.globalSettings.markdown.codeBlockIndent = indent;
    this.markModified("markdown", "codeBlockIndent");
    this.save();
  }

  getWarnings(): WarningSettings {
    return { ...this.settings.warnings };
  }

  setWarnings(warnings: WarningSettings): void {
    this.globalSettings.warnings = { ...warnings };
    this.markModified("warnings");
    this.save();
  }

  /**
   * Effective discovery settings. Absent blocks and malformed values fail
   * closed to the defaults: enabled, no untrusted bypass, every source and
   * every kind enabled (missing source/kind entries read as enabled by the
   * consumers). Read-only, like the other optional-block getters: defaults are
   * never written back to the settings file.
   */
  getDiscoverySettings(): DiscoverySettings {
    return getDiscoverySettings(this.settings);
  }

  setDiscoveryEnabled(enabled: boolean): void {
    this.globalSettings.discovery = { ...this.globalSettings.discovery, enabled };
    this.markModified("discovery", "enabled");
    this.save();
  }

  setDiscoveryAllowUntrusted(allowUntrusted: boolean): void {
    this.globalSettings.discovery = { ...this.globalSettings.discovery, allowUntrusted };
    this.markModified("discovery", "allowUntrusted");
    this.save();
  }
}

export { FIRST_RUN_SCENE_REVISION } from "./settings-types.ts";
export type { SettingsError } from "./settings-manager-storage.ts";
export type {
  BranchSummarySettings,
  CompactionSettings,
  DefaultProjectTrust,
  DiscoverySettings,
  FirstRunAnswers,
  FirstRunCompletion,
  FirstRunDefaults,
  FirstRunModelSelection,
  FirstRunOutcome,
  FirstRunState,
  ImageSettings,
  InterfaceSettings,
  MarkdownSettings,
  PackageSource,
  ProviderRetrySettings,
  RetrySettings,
  Settings,
  TerminalSettings,
  ThinkingBudgetsSettings,
  TransportSetting,
  WarningSettings,
} from "./settings-types.ts";
