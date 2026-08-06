import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Transport } from "@synthryn/sypi-ai";
import { getAgentDir } from "../config.ts";
import { normalizePath } from "../utils/paths.ts";
import { isAppearanceMode, type AppearanceMode } from "./appearance.ts";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS } from "./http-dispatcher.ts";
import type { ScopedSettingsReader } from "./profile.ts";
import {
  FileSettingsStorage,
  InMemorySettingsStorage,
  type SettingsScope,
  type SettingsStorage,
} from "./settings-storage.ts";
import { motionLevel, type MotionLevel } from "./tui/motion.ts";
import {
  createCompletedFirstRunReceipt,
  createFirstRunAnswers,
  createSkippedFirstRunReceipt,
  firstRunModelSelectionFromSettings,
  isFirstRunCompletion,
  isFirstRunModelSelection,
  isNonBlankString,
} from "./first-run.ts";
import { deepMergeSettings, migrateSettings, parseTimeoutSetting } from "./settings-migrations.ts";
import type {
  FirstRunCompletion,
  FirstRunDefaults,
  FirstRunModelSelection,
  FirstRunState,
} from "./first-run.ts";

export interface CompactionSettings {
  enabled?: boolean; // default: true
  reserveTokens?: number; // default: 16384
  keepRecentTokens?: number; // default: 20000
}

export interface BranchSummarySettings {
  reserveTokens?: number; // default: 16384 (tokens reserved for prompt + LLM response)
  skipPrompt?: boolean; // default: false - when true, skips "Summarize branch?" prompt and defaults to no summary
}

export interface ProviderRetrySettings {
  timeoutMs?: number; // SDK/provider request timeout in milliseconds
  maxRetries?: number; // SDK/provider retry attempts
  maxRetryDelayMs?: number; // default: 60000 (max server-requested delay before failing)
}

export interface RetrySettings {
  enabled?: boolean; // default: true
  maxRetries?: number; // default: 3
  baseDelayMs?: number; // default: 2000 (exponential backoff: 2s, 4s, 8s)
  provider?: ProviderRetrySettings;
}

export interface TerminalSettings {
  showImages?: boolean; // default: true (only relevant if terminal supports images)
  imageWidthCells?: number; // default: 60 (preferred inline image width in terminal cells)
  clearOnShrink?: boolean; // default: false (clear empty rows when content shrinks)
  showTerminalProgress?: boolean; // default: false (OSC 9;4 terminal progress indicators)
}

export interface ImageSettings {
  autoResize?: boolean; // default: true (resize images to 2000x2000 max for better model compatibility)
  blockImages?: boolean; // default: false - when true, prevents all images from being sent to LLM providers
}

export interface ThinkingBudgetsSettings {
  minimal?: number;
  low?: number;
  medium?: number;
  high?: number;
}

export interface MarkdownSettings {
  codeBlockIndent?: string; // default: "  "
}

export interface WarningSettings {
  anthropicExtraUsage?: boolean; // default: true
}

export interface InterfaceSettings {
  motion?: MotionLevel;
  appearance?: AppearanceMode;
}

export type DefaultProjectTrust = "ask" | "always" | "never";

export type TransportSetting = Transport;

/**
 * Package source for npm/git packages.
 * - String form: load all resources from the package
 * - Object form: filter which resources to load
 * - autoload=false: start empty and only apply explicit resource patterns
 */
export type PackageSource =
  | string
  | {
      source: string;
      extensionApi?: string;
      autoload?: boolean;
      extensions?: string[];
      skills?: string[];
      prompts?: string[];
      themes?: string[];
    };

export { FIRST_RUN_SCENE_REVISION } from "./first-run.ts";
export type {
  FirstRunAnswers,
  FirstRunCompletion,
  FirstRunDefaults,
  FirstRunModelSelection,
  FirstRunOutcome,
  FirstRunState,
} from "./first-run.ts";

export interface Settings {
  lastChangelogVersion?: string;
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingLevel;
  transport?: TransportSetting; // default: "auto"
  steeringMode?: "all" | "one-at-a-time";
  followUpMode?: "all" | "one-at-a-time";
  theme?: string;
  compaction?: CompactionSettings;
  branchSummary?: BranchSummarySettings;
  retry?: RetrySettings;
  hideThinkingBlock?: boolean;
  showCacheMissNotices?: boolean; // default: false - show transcript notices for significant prompt-cache misses
  externalEditor?: string; // Command for Ctrl+G external editor; takes precedence over VISUAL/EDITOR
  shellPath?: string; // Custom shell path (e.g., for Cygwin users on Windows); supports leading ~ expansion
  quietStartup?: boolean;
  defaultProjectTrust?: DefaultProjectTrust; // default: "always"; global setting only
  shellCommandPrefix?: string; // Prefix prepended to every bash command (e.g., "shopt -s expand_aliases" for alias support)
  npmCommand?: string[]; // Command used for npm package lookup/install operations, argv-style (e.g., ["mise", "exec", "node@20", "--", "npm"])
  collapseChangelog?: boolean; // Show condensed changelog after update (use /changelog for full)
  enableInstallTelemetry?: boolean; // default: false - provider attribution headers on OpenRouter, Cloudflare, and NVIDIA NIM requests
  enableAnalytics?: boolean; // default: false - opt-in analytics data sharing
  firstRun?: FirstRunCompletion;
  packages?: PackageSource[]; // Array of npm/git package sources (string or object with filtering)
  skills?: string[]; // Array of local skill file paths or directories
  prompts?: string[]; // Array of local prompt template paths or directories
  themes?: string[]; // Array of local theme file paths or directories
  enableSkillCommands?: boolean; // default: true - register skills as /skill:name commands
  terminal?: TerminalSettings;
  images?: ImageSettings;
  doubleEscapeAction?: "fork" | "tree" | "none"; // Action for double-escape with empty editor (default: "tree")
  treeFilterMode?: "default" | "no-tools" | "user-only" | "labeled-only" | "all"; // Default filter when opening /tree
  thinkingBudgets?: ThinkingBudgetsSettings; // Custom token budgets for thinking levels
  editorPaddingX?: number; // Horizontal padding for input editor (default: 0)
  outputPad?: 0 | 1; // Horizontal padding for chat message output (default: 1)
  autocompleteMaxVisible?: number; // Max visible items in autocomplete dropdown (default: 5)
  showHardwareCursor?: boolean; // Show terminal cursor while still positioning it for IME
  markdown?: MarkdownSettings;
  warnings?: WarningSettings;
  ui?: InterfaceSettings;
  sessionDir?: string; // Custom session storage directory (same format as --session-dir CLI flag)
  httpProxy?: string; // Proxy URL applied as HTTP_PROXY and HTTPS_PROXY for SyPi-managed HTTP clients
  httpIdleTimeoutMs?: number; // HTTP header/body idle timeout in milliseconds; 0 disables it
  websocketConnectTimeoutMs?: number; // WebSocket connect/open handshake timeout in milliseconds; 0 disables it
}

export interface SettingsManagerCreateOptions {
  projectTrusted?: boolean;
  scopedSettingsReader?: ScopedSettingsReader;
}

export interface SettingsError {
  scope: SettingsScope;
  error: Error;
}

export class SettingsManager {
  private storage: SettingsStorage;
  private globalSettings: Settings;
  private projectSettings: Settings;
  private settings: Settings;
  private projectTrusted: boolean;
  private modifiedFields = new Set<keyof Settings>(); // Track global fields modified during session
  private modifiedNestedFields = new Map<keyof Settings, Set<string>>(); // Track global nested field modifications
  private modifiedProjectFields = new Set<keyof Settings>(); // Track project fields modified during session
  private modifiedProjectNestedFields = new Map<keyof Settings, Set<string>>(); // Track project nested field modifications
  private globalSettingsLoadError: Error | null = null; // Track if global settings file had parse errors
  private firstRunRepairSnapshot: string | undefined;
  private projectSettingsLoadError: Error | null = null; // Track if project settings file had parse errors
  private writeQueue: Promise<void> = Promise.resolve();
  private errors: SettingsError[];
  private readonly firstRunDefaults: FirstRunDefaults;

  private constructor(
    storage: SettingsStorage,
    initialGlobal: Settings,
    initialProject: Settings,
    globalLoadError: Error | null = null,
    projectLoadError: Error | null = null,
    initialErrors: SettingsError[] = [],
    projectTrusted = true,
    firstRunDefaults: FirstRunDefaults = { shareAnalytics: false },
    globalSettingsSnapshot: string | undefined,
  ) {
    this.storage = storage;
    this.globalSettings = initialGlobal;
    this.projectSettings = initialProject;
    this.projectTrusted = projectTrusted;
    this.globalSettingsLoadError = globalLoadError;
    this.firstRunRepairSnapshot = this.needsFirstRunRepair() ? globalSettingsSnapshot : undefined;
    this.projectSettingsLoadError = projectLoadError;
    this.errors = [...initialErrors];
    this.firstRunDefaults = firstRunDefaults;
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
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
    const globalLoad = SettingsManager.tryLoadFromStorage(storage, "global");
    const projectLoad = SettingsManager.tryLoadFromStorage(storage, "project", projectTrusted);
    const initialErrors: SettingsError[] = [];
    if (globalLoad.error) {
      initialErrors.push({ scope: "global", error: globalLoad.error });
    }
    if (projectLoad.error) {
      initialErrors.push({ scope: "project", error: projectLoad.error });
    }

    return new SettingsManager(
      storage,
      globalLoad.settings,
      projectLoad.settings,
      globalLoad.error,
      projectLoad.error,
      initialErrors,
      projectTrusted,
      firstRunDefaults,
      globalLoad.snapshot,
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

  private static readStorageSnapshot(
    storage: SettingsStorage,
    scope: SettingsScope,
    projectTrusted = true,
  ): string | undefined {
    if (scope === "project" && !projectTrusted) {
      return undefined;
    }

    let content: string | undefined;
    storage.withLock(scope, (current) => {
      content = current;
      return undefined;
    });

    return content;
  }

  private static tryLoadFromStorage(
    storage: SettingsStorage,
    scope: SettingsScope,
    projectTrusted = true,
  ): { settings: Settings; error: Error | null; snapshot: string | undefined } {
    let snapshot: string | undefined;
    try {
      snapshot = SettingsManager.readStorageSnapshot(storage, scope, projectTrusted);
      return {
        settings: snapshot ? migrateSettings(JSON.parse(snapshot) as Record<string, unknown>) : {},
        error: null,
        snapshot,
      };
    } catch (error) {
      return { settings: {}, error: error as Error, snapshot };
    }
  }

  getGlobalSettings(): Settings {
    return structuredClone(this.globalSettings);
  }

  getProjectSettings(): Settings {
    return structuredClone(this.projectSettings);
  }

  isProjectTrusted(): boolean {
    return this.projectTrusted;
  }

  setProjectTrusted(trusted: boolean): void {
    if (this.projectTrusted === trusted) {
      return;
    }

    this.projectTrusted = trusted;
    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();

    if (!trusted) {
      this.projectSettings = {};
      this.projectSettingsLoadError = null;
      this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
      return;
    }

    const projectLoad = SettingsManager.tryLoadFromStorage(this.storage, "project", trusted);
    this.projectSettings = projectLoad.settings;
    this.projectSettingsLoadError = projectLoad.error;
    if (projectLoad.error) {
      this.recordError("project", projectLoad.error);
    }
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  async reload(): Promise<void> {
    await this.writeQueue;
    const globalLoad = SettingsManager.tryLoadFromStorage(this.storage, "global");
    if (!globalLoad.error) {
      this.globalSettings = globalLoad.settings;
      this.globalSettingsLoadError = null;
    } else {
      this.globalSettingsLoadError = globalLoad.error;
      this.recordError("global", globalLoad.error);
    }
    this.firstRunRepairSnapshot = this.needsFirstRunRepair() ? globalLoad.snapshot : undefined;

    this.modifiedFields.clear();
    this.modifiedNestedFields.clear();
    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();

    const projectLoad = SettingsManager.tryLoadFromStorage(
      this.storage,
      "project",
      this.projectTrusted,
    );
    if (!projectLoad.error) {
      this.projectSettings = projectLoad.settings;
      this.projectSettingsLoadError = null;
    } else {
      this.projectSettingsLoadError = projectLoad.error;
      this.recordError("project", projectLoad.error);
    }

    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  /** Apply additional overrides on top of current settings */
  applyOverrides(overrides: Partial<Settings>): void {
    this.settings = deepMergeSettings(this.settings, overrides);
  }

  /** Mark a global field as modified during this session */
  private markModified(field: keyof Settings, nestedKey?: string): void {
    this.modifiedFields.add(field);
    if (nestedKey) {
      const nested = this.modifiedNestedFields.get(field) ?? new Set<string>();
      nested.add(nestedKey);
      this.modifiedNestedFields.set(field, nested);
    }
  }

  /** Mark a project field as modified during this session */
  private markProjectModified(field: keyof Settings, nestedKey?: string): void {
    this.modifiedProjectFields.add(field);
    if (nestedKey) {
      const nested = this.modifiedProjectNestedFields.get(field) ?? new Set<string>();
      nested.add(nestedKey);
      this.modifiedProjectNestedFields.set(field, nested);
    }
  }

  private assertProjectTrustedForWrite(): void {
    if (!this.projectTrusted) {
      throw new Error("settings: project is not trusted; refusing to write project settings");
    }
  }

  private recordError(scope: SettingsScope, error: unknown): void {
    const normalizedError = error instanceof Error ? error : new Error(String(error));
    this.errors.push({ scope, error: normalizedError });
  }

  private clearModifiedScope(scope: SettingsScope): void {
    if (scope === "global") {
      this.modifiedFields.clear();
      this.modifiedNestedFields.clear();
      return;
    }

    this.modifiedProjectFields.clear();
    this.modifiedProjectNestedFields.clear();
  }

  private enqueueWrite(scope: SettingsScope, task: () => void): void {
    this.writeQueue = this.writeQueue
      .then(() => this.runWriteTask(scope, task))
      .catch((error) => {
        this.recordError(scope, error);
      });
  }

  private async runWriteTask(scope: SettingsScope, task: () => void): Promise<void> {
    if (scope === "project") {
      this.assertProjectTrustedForWrite();
    }
    task();
    this.clearModifiedScope(scope);
  }

  private cloneModifiedNestedFields(
    source: Map<keyof Settings, Set<string>>,
  ): Map<keyof Settings, Set<string>> {
    const snapshot = new Map<keyof Settings, Set<string>>();
    for (const [key, value] of source.entries()) {
      snapshot.set(key, new Set(value));
    }
    return snapshot;
  }

  private persistScopedSettings(
    scope: SettingsScope,
    snapshotSettings: Settings,
    modifiedFields: Set<keyof Settings>,
    modifiedNestedFields: Map<keyof Settings, Set<string>>,
  ): void {
    this.storage.withLock(scope, (current) => {
      const currentFileSettings = current
        ? migrateSettings(JSON.parse(current) as Record<string, unknown>)
        : {};
      const mergedSettings: Settings = { ...currentFileSettings };
      for (const field of modifiedFields) {
        const value = snapshotSettings[field];
        const nestedModified = modifiedNestedFields.get(field);
        if (nestedModified !== undefined && typeof value === "object" && value !== null) {
          const baseNested = (currentFileSettings[field] as Record<string, unknown>) ?? {};
          const inMemoryNested = value as Record<string, unknown>;
          const mergedNested = { ...baseNested };
          for (const nestedKey of nestedModified) {
            mergedNested[nestedKey] = inMemoryNested[nestedKey];
          }
          (mergedSettings as Record<string, unknown>)[field] = mergedNested;
        } else {
          (mergedSettings as Record<string, unknown>)[field] = value;
        }
      }

      return JSON.stringify(mergedSettings, null, 2);
    });
  }

  private save(): void {
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

    if (this.globalSettingsLoadError) {
      return;
    }

    const snapshotGlobalSettings = structuredClone(this.globalSettings);
    const modifiedFields = new Set(this.modifiedFields);
    const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedNestedFields);

    this.enqueueWrite("global", () => {
      this.persistScopedSettings(
        "global",
        snapshotGlobalSettings,
        modifiedFields,
        modifiedNestedFields,
      );
    });
  }

  private saveProjectSettings(settings: Settings): void {
    this.assertProjectTrustedForWrite();
    this.projectSettings = structuredClone(settings);
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);

    if (this.projectSettingsLoadError) {
      return;
    }

    const snapshotProjectSettings = structuredClone(this.projectSettings);
    const modifiedFields = new Set(this.modifiedProjectFields);
    const modifiedNestedFields = this.cloneModifiedNestedFields(this.modifiedProjectNestedFields);
    this.enqueueWrite("project", () => {
      this.persistScopedSettings(
        "project",
        snapshotProjectSettings,
        modifiedFields,
        modifiedNestedFields,
      );
    });
  }

  private updateProjectSettings(field: keyof Settings, update: (settings: Settings) => void): void {
    this.assertProjectTrustedForWrite();
    const projectSettings = structuredClone(this.projectSettings);
    update(projectSettings);
    this.markProjectModified(field);
    this.saveProjectSettings(projectSettings);
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  drainErrors(): SettingsError[] {
    const drained = [...this.errors];
    this.errors = [];
    return drained;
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

  getThemeSetting(): string | undefined {
    const value = this.settings["theme"];
    if (typeof value === "string") return value;
    return undefined;
  }

  /** A slash means a stored light/dark pair, which only resolveThemeSetting can split. */
  getTheme(): string | undefined {
    const theme = this.getThemeSetting();
    return theme?.includes("/") ? undefined : theme;
  }

  getMotionLevel(
    environment: Readonly<Record<string, string | undefined>> = process.env,
  ): MotionLevel {
    return motionLevel(this.settings.ui?.motion, environment);
  }

  setTheme(theme: string): void {
    this.globalSettings.theme = theme;
    this.markModified("theme");
    this.save();
  }

  getAppearanceMode(): AppearanceMode {
    const value = this.settings.ui?.appearance;
    return isAppearanceMode(value) ? value : "system";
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

  getDefaultProjectTrust(): DefaultProjectTrust {
    const value = this.globalSettings.defaultProjectTrust;
    return value === "always" || value === "never" ? value : "always";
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

  getEnableAnalytics(): boolean {
    return this.settings["enableAnalytics"] ?? false;
  }

  getFirstRunCompletion(): FirstRunCompletion | undefined {
    if (this.firstRunRepairError()) return undefined;
    const completion = this.globalSettings.firstRun;
    if (!isFirstRunCompletion(completion)) return undefined;
    return structuredClone(completion);
  }

  getFirstRunState(): FirstRunState {
    const repairError = this.firstRunRepairError();
    if (repairError) return { status: "repair", error: repairError };
    const completion = this.getFirstRunCompletion();
    return completion
      ? { status: "complete", completion }
      : { status: "pending", defaults: { ...this.firstRunDefaults } };
  }

  private firstRunRepairError(): Error | undefined {
    if (this.globalSettingsLoadError) {
      return new Error(
        `settings: repair malformed global settings before continuing: ${this.globalSettingsLoadError.message}`,
      );
    }
    if (
      this.globalSettings.firstRun !== undefined &&
      !isFirstRunCompletion(this.globalSettings.firstRun)
    ) {
      return new Error("settings: repair malformed first-run completion before continuing");
    }
    return undefined;
  }

  private needsFirstRunRepair(): boolean {
    return (
      this.globalSettingsLoadError !== null ||
      (this.globalSettings.firstRun !== undefined &&
        !isFirstRunCompletion(this.globalSettings.firstRun))
    );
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
    const repairError = this.firstRunRepairError();
    if (repairError) throw repairError;
    if (!Number.isSafeInteger(completedAt) || completedAt < 0) {
      throw new Error(
        "settings: first-run completion timestamp must be a non-negative safe integer",
      );
    }
    if (!isNonBlankString(theme)) {
      throw new Error("settings: first-run completion theme must be a non-empty string");
    }
    if (modelSelection !== undefined && !isFirstRunModelSelection(modelSelection)) {
      throw new Error("settings: first-run model selection requires a provider and model");
    }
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
    const repairError = this.firstRunRepairError();
    if (repairError) throw repairError;
    if (!Number.isSafeInteger(completedAt) || completedAt < 0) {
      throw new Error(
        "settings: first-run completion timestamp must be a non-negative safe integer",
      );
    }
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
    if (!Number.isSafeInteger(completedAt) || completedAt < 0) {
      throw new Error(
        "settings: first-run completion timestamp must be a non-negative safe integer",
      );
    }
    await this.writeQueue;
    if (!this.firstRunRepairError()) {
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
      if (currentSettings && !this.hasMalformedFirstRunCompletion(currentSettings)) {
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
    this.settings = deepMergeSettings(this.globalSettings, this.projectSettings);
  }

  private hasMalformedFirstRunCompletion(settings: Settings): boolean {
    return settings["firstRun"] !== undefined && !isFirstRunCompletion(settings["firstRun"]);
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
}
