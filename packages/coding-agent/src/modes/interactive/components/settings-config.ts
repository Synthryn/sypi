import type { ThinkingLevel, ToolExecutionMode } from "@synthryn/sypi-agent-core";
import type { Transport } from "@synthryn/sypi-ai";
import type { TUI } from "@synthryn/sypi-tui";
import type { AppearanceMode } from "../../../core/appearance.ts";
import type { DiscoverySettings, MotionLevel } from "../../../core/settings-types.ts";
import type {
  SettingsContribution,
  SettingsTabContribution,
} from "../../../core/tui/settings-contributions.ts";
import type {
  DefaultProjectTrust,
  PackageSource,
  ThinkingBudgetsSettings,
  WarningSettings,
} from "../../../core/settings-manager.ts";
import type { PermissionRule } from "../../../core/permission-rules.ts";
import type { ExtensionSummary } from "../../../core/extensions/runner.ts";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import type { TerminalTheme } from "../theme/theme.ts";
import type {
  SettingsModelFact,
  SettingsModelsSource,
  SettingsProviderFact,
} from "./settings-models.ts";
import type { SettingsUsageOptions, SettingsUsageSource } from "./settings-usage.ts";
import type { ProfileWorkspaceOptions } from "./profile-workspace.ts";
import type { StatuslineSettings } from "../../../core/tui/statusline/statusline-state.ts";
import type { PresentationProfileSelectorComponent } from "./presentation-profile-selector.ts";
import type { ModelsJsonDocument } from "../../../core/model-config.ts";
import type { DebugSettingsConfig } from "./settings-debug.ts";

export interface RetryConfig {
  enabled: boolean;
  maxRetries: number;
  baseDelayMs: number;
  failoverModels?: string[];
  providerTimeoutMs?: number;
  providerMaxRetries?: number;
  providerMaxRetryDelayMs: number;
}

export interface ShellConfig {
  shellPath?: string;
  shellCommandPrefix?: string;
  npmCommand?: string;
}

export interface SettingsDocumentConfig {
  readonly global: () => Readonly<Record<string, unknown>>;
  readonly project: () => Readonly<Record<string, unknown>>;
  readonly projectTrusted: () => boolean;
  readonly setGlobal: (settings: Readonly<Record<string, unknown>>) => void;
  readonly setProject: (settings: Readonly<Record<string, unknown>>) => void;
  readonly editor: {
    readonly tui: TUI;
    readonly keybindings: KeybindingsManager;
    readonly externalEditorCommand: string;
  };
  readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
}

export interface ModelsDocumentConfig {
  readonly read: () => ModelsJsonDocument;
  readonly write: (document: ModelsJsonDocument) => void;
  readonly editor: SettingsDocumentConfig["editor"];
  readonly onNotice: SettingsDocumentConfig["onNotice"];
}

export interface PermissionProfileSnapshot {
  readonly profile: string;
  readonly profileSource: "global selection" | "project pin";
  readonly ruleset: string;
  readonly rulesetSource: "default" | "profile" | "project override";
  readonly rulesetPinnedBy?: string;
  readonly agentTools?: readonly string[];
  readonly agentToolsSource: "session default" | "profile" | "project override";
  readonly agentToolsPinnedBy?: string;
  readonly subagentTools?: readonly string[];
  readonly subagentToolsSource: "role defaults" | "profile" | "project override";
  readonly subagentToolsPinnedBy?: string;
  readonly policyError?: string;
}

export interface SettingsConfig {
  /** Optional command route, such as `appearance/theme` or `models`. */
  settingsDeepLink?: string;
  autoCompact: boolean;
  showImages: boolean;
  imageWidthCells: number;
  autoResizeImages: boolean;
  blockImages: boolean;
  enableSkillCommands: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  workingIndicator: "derived" | "model-intent";
  showWorkingStatus: boolean;
  toolExecutionMode: ToolExecutionMode;
  transport: Transport;
  httpIdleTimeoutMs: number;
  thinkingLevel: ThinkingLevel;
  availableThinkingLevels: ThinkingLevel[];
  currentTheme: string;
  appearance: AppearanceMode;
  terminalTheme: TerminalTheme;
  availableThemes: string[];
  hideThinkingBlock: boolean;
  toolOutputExpanded: boolean;
  showCacheMissNotices: boolean;
  collapseChangelog: boolean;
  enableInstallTelemetry: boolean;
  enableTelemetry: boolean;
  treeFilterMode: "default" | "no-tools" | "user-only" | "labeled-only" | "all";
  showHardwareCursor: boolean;
  editorPaddingX: number;
  composerPlaceholder: string;
  outputPad: 0 | 1;
  autocompleteMaxVisible: number;
  composerHistoryLimit: number;
  quietStartup: boolean;
  updateCheck: boolean;
  showStarInvite: boolean;
  defaultProjectTrust: DefaultProjectTrust;
  clearOnShrink: boolean;
  showTerminalProgress: boolean;
  warnings: WarningSettings;
  doubleEscapeAction: "fork" | "tree" | "none";
  enableAnalytics: boolean;
  retry: RetryConfig;
  httpProxy?: string;
  websocketConnectTimeoutMs?: number;
  externalEditorCommand: string;
  shell: ShellConfig;
  sessionDir?: string;
  codeBlockIndent: string;
  thinkingBudgets: ThinkingBudgetsSettings;
  branchSummary: { reserveTokens: number; skipPrompt: boolean };
  compactionTokens: { reserveTokens: number; keepRecentTokens: number };
  models?: {
    readonly source: SettingsModelsSource;
    readonly active?: { readonly provider: string; readonly id: string };
    readonly providers?: readonly SettingsProviderFact[];
    readonly loginProvider?: (providerId: string) => void;
    select(model: SettingsModelFact): Promise<void>;
  };
  usage?: SettingsUsageSource & Pick<SettingsUsageOptions, "isProviderConfigured">;
  presentation?: {
    readonly currentValue: string;
    open(done: () => void): PresentationProfileSelectorComponent;
  };
  /** Host-owned route content for persistent profile state. */
  profiles?: Omit<ProfileWorkspaceOptions, "onClose">;
  /** Global and trusted project settings documents for the advanced editor. */
  configuration?: SettingsDocumentConfig;
  /** Credential-blind editor for custom provider/model definitions in models.json. */
  modelsDocument?: ModelsDocumentConfig;
  /** Runtime diagnostics and launch-environment inspection for debugging. */
  debug?: DebugSettingsConfig;
  /** Global motion preference; environment overrides remain visible in the description. */
  motion?: {
    readonly currentValue: MotionLevel;
    readonly set: (level: MotionLevel) => void;
  };
  /** Resource discovery switchboard; per-source and per-kind overrides stay in JSON. */
  discovery?: {
    readonly current: Pick<DiscoverySettings, "enabled" | "allowUntrusted">;
    readonly setEnabled: (enabled: boolean) => void;
    readonly setAllowUntrusted: (allowUntrusted: boolean) => void;
  };
  /** Statusline segment order editor backed by the active profile's block. */
  statusline?: {
    /** Name of the profile whose `statusline.order` edits target. */
    readonly profile: () => string;
    /** Currently-listed segment ids; empty means the built-in default order. */
    readonly order: () => readonly string[];
    /** Persist the whitelist; an empty array restores the built-in default. */
    readonly setOrder: (order: readonly string[]) => void;
    /** Display path of the layer that pins the order, when one outranks the
     *  file `setOrder` writes; the editor then lists it read-only. */
    readonly orderPinnedBy?: () => string | undefined;
    /** Live snapshot of the effective statusline toggles + thresholds, so the
     *  submenu preview honors the real tempo/usageLimit/etc. switches. */
    readonly statuslineSettings: () => StatuslineSettings;
  };
  /** Extension management: installed registry and package-source document. */
  extensions?: {
    readonly installed: readonly ExtensionSummary[];
    readonly packages: () => readonly PackageSource[];
    readonly setPackages: (packages: readonly PackageSource[]) => void;
    readonly tui: TUI;
    readonly keybindings: KeybindingsManager;
    readonly externalEditorCommand: string;
    readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  };
  /** User-configured search roots for skills, prompt templates, and themes. */
  resources?: {
    readonly skills: () => readonly string[];
    readonly prompts: () => readonly string[];
    readonly themes: () => readonly string[];
    readonly setSkills: (paths: readonly string[]) => void;
    readonly setPrompts: (paths: readonly string[]) => void;
    readonly setThemes: (paths: readonly string[]) => void;
    readonly tui: TUI;
    readonly keybindings: KeybindingsManager;
    readonly externalEditorCommand: string;
    readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  };
  /** User-scoped package installation for external theme/resource packages. */
  themePackages?: {
    readonly packages: () => readonly PackageSource[];
    readonly install: (source: string) => Promise<void>;
    readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  };
  /** Approval-policy ruleset management backed by the permission ruleset store. */
  permissions?: {
    readonly snapshot: () => PermissionProfileSnapshot;
    readonly knownTools: () => readonly string[];
    readonly setRuleset: (name: string) => void;
    readonly setAgentTools: (tools: readonly string[] | undefined) => void;
    readonly setSubagentTools: (tools: readonly string[] | undefined) => void;
    readonly listRulesets: () => readonly string[];
    readonly rules: (name: string) => readonly PermissionRule[];
    readonly addRule: (name: string, rule: PermissionRule) => void;
    readonly writeRules: (name: string, rules: readonly PermissionRule[]) => void;
    readonly onNotice: (message: string, level: "info" | "warning" | "error") => void;
  };
  /**
   * Extension-owned tabs and rows adapted by the extension runner.
   */
  tabs?: readonly SettingsTabContribution[];
  contributions?: readonly SettingsContribution[];
}

export interface SettingsCallbacks {
  onProfilesOpen: () => void;
  onResetOnboarding: () => void;
  onLoginProvider?: (providerId: string) => void;
  /** Wipe global configuration (settings, profiles, statusline order, keybindings) and re-seed bundled defaults. */
  onResetToDefaults: () => void;
  onAutoCompactChange: (enabled: boolean) => void;
  onShowImagesChange: (enabled: boolean) => void;
  onImageWidthCellsChange: (width: number) => void;
  onAutoResizeImagesChange: (enabled: boolean) => void;
  onBlockImagesChange: (blocked: boolean) => void;
  onEnableSkillCommandsChange: (enabled: boolean) => void;
  onSteeringModeChange: (mode: "all" | "one-at-a-time") => void;
  onFollowUpModeChange: (mode: "all" | "one-at-a-time") => void;
  onWorkingIndicatorChange: (mode: "derived" | "model-intent") => void;
  onShowWorkingStatusChange: (shown: boolean) => void;
  onToolExecutionModeChange: (mode: ToolExecutionMode) => void;
  onTransportChange: (transport: Transport) => void;
  onHttpIdleTimeoutMsChange: (timeoutMs: number) => void;
  onThinkingLevelChange: (level: ThinkingLevel) => void;
  onThemeChange: (theme: string) => void;
  onAppearanceChange: (appearance: AppearanceMode) => void;
  onThemePreview?: (theme: string) => void;
  onHideThinkingBlockChange: (hidden: boolean) => void;
  onToolOutputExpandedChange: (expanded: boolean) => void;
  onShowCacheMissNoticesChange: (shown: boolean) => void;
  onCollapseChangelogChange: (collapsed: boolean) => void;
  onEnableInstallTelemetryChange: (enabled: boolean) => void;
  onEnableTelemetryChange: (enabled: boolean) => void;
  onTreeFilterModeChange: (
    mode: "default" | "no-tools" | "user-only" | "labeled-only" | "all",
  ) => void;
  onShowHardwareCursorChange: (enabled: boolean) => void;
  onEditorPaddingXChange: (padding: number) => void;
  onComposerPlaceholderChange: (placeholder: string | undefined) => void;
  onOutputPadChange: (padding: 0 | 1) => void;
  onAutocompleteMaxVisibleChange: (maxVisible: number) => void;
  onComposerHistoryLimitChange: (limit: number) => void;
  onQuietStartupChange: (enabled: boolean) => void;
  onUpdateCheckChange: (enabled: boolean) => void;
  onShowStarInviteChange: (enabled: boolean) => void;
  onDefaultProjectTrustChange: (defaultProjectTrust: DefaultProjectTrust) => void;
  onClearOnShrinkChange: (enabled: boolean) => void;
  onShowTerminalProgressChange: (enabled: boolean) => void;
  onWarningsChange: (warnings: WarningSettings) => void;
  onDoubleEscapeActionChange: (action: "fork" | "tree" | "none") => void;
  onEnableAnalyticsChange: (enabled: boolean) => void;
  onRetryChange: (next: RetryConfig) => void;
  onHttpProxyChange: (proxy: string | undefined) => void;
  onWebSocketConnectTimeoutMsChange: (timeoutMs: number) => void;
  onExternalEditorChange: (command: string | undefined) => void;
  onShellChange: (next: ShellConfig) => void;
  onSessionDirChange: (dir: string | undefined) => void;
  onCodeBlockIndentChange: (indent: string) => void;
  onThinkingBudgetsChange: (next: ThinkingBudgetsSettings) => void;
  onBranchSummaryChange: (next: { reserveTokens: number; skipPrompt: boolean }) => void;
  onCompactionTokensChange: (next: { reserveTokens: number; keepRecentTokens: number }) => void;
  onCancel: () => void;
}
