import type { ThinkingLevel, ToolExecutionMode } from "@synthryn/sypi-agent-core";
import type { Transport } from "@synthryn/sypi-ai";
import type { AppearanceMode } from "./appearance.ts";
import type { MotionLevel } from "./tui/motion.ts";
import type {
  FirstRunAnswers,
  FirstRunCompletion,
  FirstRunDefaults,
  FirstRunModelSelection,
  FirstRunOutcome,
  FirstRunState,
} from "./first-run.ts";

export { FIRST_RUN_SCENE_REVISION } from "./first-run.ts";
export type {
  FirstRunAnswers,
  FirstRunCompletion,
  FirstRunDefaults,
  FirstRunModelSelection,
  FirstRunOutcome,
  FirstRunState,
};
export type { AppearanceMode, MotionLevel, ThinkingLevel, ToolExecutionMode };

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
  /** Ordered exact provider/model references; absent or empty disables failover. */
  failoverModels?: string[];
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

/**
 * Discovery feature switchboard. Every field is optional; absent fields and
 * malformed values fail closed to the defaults (see getDiscoverySettings).
 * `sources` maps a harness source id to which scopes feed it (absent source
 * or scope = enabled); `kinds` toggles whole resource kinds (absent kind =
 * enabled).
 */
export interface DiscoverySettings {
  enabled?: boolean; // default: true
  allowUntrusted?: boolean; // default: false - external resources load without a trust warning
  sources?: Record<string, { project?: boolean; user?: boolean }>;
  kinds?: Partial<Record<"skills" | "mcp" | "commands" | "tools", boolean>>;
}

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

export interface Settings {
  lastChangelogVersion?: string;
  defaultProvider?: string;
  defaultModel?: string;
  defaultThinkingLevel?: ThinkingLevel;
  transport?: TransportSetting; // default: "auto"
  steeringMode?: "all" | "one-at-a-time";
  followUpMode?: "all" | "one-at-a-time";
  toolExecution?: ToolExecutionMode; // default: "parallel"
  workingIndicator?: "derived" | "model-intent"; // default: "derived"; "model-intent" adds an intent phrase to every tool call
  showWorkingStatus?: boolean; // default: true - show the live working indicator while the agent runs
  theme?: string;
  compaction?: CompactionSettings;
  branchSummary?: BranchSummarySettings;
  retry?: RetrySettings;
  hideThinkingBlock?: boolean;
  toolOutputExpanded?: boolean; // default: false - initial expansion state for tool cards
  showCacheMissNotices?: boolean; // default: false - show transcript notices for significant prompt-cache misses
  externalEditor?: string; // Command for Ctrl+G external editor; takes precedence over VISUAL/EDITOR
  shellPath?: string; // Custom shell path (e.g., for Cygwin users on Windows); supports leading ~ expansion
  quietStartup?: boolean;
  updateCheck?: boolean; // default: true - check for a new version once a day at launch
  showStarInvite?: boolean; // default: true - occasionally show the dismissible GitHub star invite
  defaultProjectTrust?: DefaultProjectTrust; // default: "ask"; global setting only
  discovery?: DiscoverySettings; // discovery feature switchboard (defaults in getDiscoverySettings)
  shellCommandPrefix?: string; // Prefix prepended to every bash command (e.g., "shopt -s expand_aliases" for alias support)
  npmCommand?: string[]; // Command used for npm package lookup/install operations, argv-style (e.g., ["mise", "exec", "node@20", "--", "npm"])
  collapseChangelog?: boolean; // Show condensed changelog after update
  enableInstallTelemetry?: boolean; // default: false - provider attribution headers on OpenRouter, Cloudflare, and NVIDIA NIM requests
  enableTelemetry?: boolean; // default: false - durable local run metrics in the product state directory
  enableAnalytics?: boolean; // default: false - opt-in analytics data sharing
  debug?: boolean; // default: false - enable the interactive debug surface and richer debug logs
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
  composerPlaceholder?: string; // Single-line hint shown while the message composer is empty
  outputPad?: 0 | 1; // Horizontal padding for chat message output (default: 1)
  autocompleteMaxVisible?: number; // Max visible items in autocomplete dropdown (default: 5)
  composerHistoryLimit?: number; // In-memory prompt recall entries (default: 100, max: 500, 0 disables)
  showHardwareCursor?: boolean; // Show terminal cursor while still positioning it for IME
  markdown?: MarkdownSettings;
  warnings?: WarningSettings;
  ui?: InterfaceSettings;
  sessionDir?: string; // Custom session storage directory (same format as --session-dir CLI flag)
  httpProxy?: string; // Proxy URL applied as HTTP_PROXY and HTTPS_PROXY for SyPi-managed HTTP clients
  httpIdleTimeoutMs?: number; // HTTP header/body idle timeout in milliseconds; 0 disables it
  websocketConnectTimeoutMs?: number; // WebSocket connect/open handshake timeout in milliseconds; 0 disables it
}
