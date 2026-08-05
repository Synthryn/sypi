/**
 * AgentSession - Core abstraction for agent lifecycle and session management.
 *
 * This class is shared between all run modes (interactive, print, rpc).
 * It encapsulates:
 * - Agent state access
 * - Event subscription with automatic session persistence
 * - Model and thinking level management
 * - Compaction (manual and auto)
 * - Bash execution
 * - Session switching and branching
 *
 * Modes use this class and add their own I/O layer on top.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import type {
  Agent,
  AgentEvent,
  AgentMessage,
  AgentState,
  AgentTool,
  PrepareNextTurnContext,
  ThinkingLevel,
} from "@synthryn/sypi-agent-core";
import { contentText } from "@synthryn/sypi-ai";
import type {
  Api,
  AssistantMessage,
  AuthResult,
  CacheRetention,
  Context,
  ImageContent,
  Model,
  ProviderHeaders,
  TextContent,
  Transport,
  Usage,
} from "@synthryn/sypi-ai/compat";
import {
  clampThinkingLevel,
  cleanupSessionResources,
  getSupportedThinkingLevels,
  isContextOverflow,
  isRetryableAssistantError,
  modelsAreEqual,
  type RetryCallbacks,
  streamSimple,
} from "@synthryn/sypi-ai/compat";
import { getAgentDir } from "../config.ts";
import type { ContextRuntimeSnapshot } from "./context-runtime-snapshot.ts";
import { getThemeByName, theme } from "../modes/interactive/theme/theme.ts";
import { stripFrontmatter } from "../utils/frontmatter.ts";
import { resolvePath } from "../utils/paths.ts";
import { sleep } from "../utils/sleep.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "./auth-guidance.ts";
import { formatAuthExpiryBanner, formatAuthNote, readAuthNote } from "./auth-note.ts";
import { createCheapQueryHost } from "./cheap-query.ts";
import { createLiveSideRequestPrefix, type LiveSideRequestPrefix } from "./side-request.ts";
import type { PromptCacheAuditSummary } from "./prompt-cache-audit.ts";
import { runSessionDigest } from "./digest.ts";
import { EffortPreferences } from "./effort.ts";
import {
  readBashTimeoutProfile,
  readBashOutputMinimizerEnabled,
  readInputFillerEnabled,
  readOutputCleanerEnabled,
  readProfileBlock,
  readStructuralSummaryThreshold,
  resolveProfileName,
  setActiveProfile,
} from "./profile.ts";
import { cleanInteractiveInput } from "./input-clean.ts";
import {
  COMPACTION_NUDGE_TEXT,
  COMPACTION_NUDGE_TYPE,
  ContextTurnPolicy,
} from "./context-turn-policy.ts";
import { installLoopGuard } from "./loop-guard.ts";
import type { PermissionAuthorityService } from "./permission-authority-service.ts";
import {
  CheckpointLifecycle,
  type CheckpointLifecycleHost,
  type CheckpointSnapshotFailureDiagnostic,
} from "./checkpoint-lifecycle.ts";
import { CHECKPOINT_SESSION_ENTRY_TYPE, lastSessionEntryId } from "./checkpoint-session.ts";
import { deriveIntentLabel } from "./checkpoint-store.ts";
import { cleanAssistantContent } from "./output-clean.ts";
import { type BashResult, executeBashWithOperations } from "./bash-executor.ts";
import {
  type CompactionResult,
  calculateContextTokens,
  collectEntriesForBranchSummary,
  compact,
  estimateContextTokens,
  estimateTokens,
  generateBranchSummary,
  prepareCompaction,
  readCompactionCut,
  readCompactionRules,
  seedCompactionRules,
  shouldCompact,
} from "./compaction/index.ts";
import {
  COMPACTION_SEGMENTS_TYPE,
  compactionSessionId,
  writeCompactionSegments,
} from "./compaction-segments.ts";
import { DEFAULT_THINKING_LEVEL } from "./defaults.ts";
import { exportSessionToHtml, type ToolHtmlRenderer } from "./export-html/index.ts";
import { createToolHtmlRenderer } from "./export-html/tool-renderer.ts";
import {
  type ContextUsage,
  type ExtensionCommandContextActions,
  type ExtensionErrorListener,
  type ExtensionMode,
  ExtensionRunner,
  type ExtensionUIContext,
  type InputSource,
  type MessageEndEvent,
  type MessageStartEvent,
  type MessageUpdateEvent,
  type ReplacedSessionContext,
  type SessionBeforeCompactResult,
  type SessionBeforeTreeResult,
  type SessionStartEvent,
  type ShutdownHandler,
  type ToolDefinition,
  type ToolExecutionEndEvent,
  type ToolExecutionStartEvent,
  type ToolExecutionUpdateEvent,
  type ToolInfo,
  type TreePreparation,
  type TurnEndEvent,
  type TurnStartEvent,
  wrapRegisteredTools,
} from "./extensions/index.ts";
import { emitSessionShutdownEvent } from "./extensions/runner.ts";
import type { CheapQueryHost, ProviderAuthHost } from "./extensions/types.ts";
import { createExtensionOAuthHost } from "./extension-oauth-host.ts";
import type { ContextAppendAdmission } from "./context-append.ts";
import type { PermissionApprovalHost } from "./permission-approval-host.ts";
import { ToolResultRedactor } from "./tool-result-redaction.ts";
import { createToolResultVirtualReadResolver } from "./tool-results.ts";
import type { BashExecutionMessage, CustomMessage } from "./messages.ts";
import { ModelRegistry } from "./model-registry.ts";
import { createInteractiveModelProviderAuthHost, type ModelRuntime } from "./model-runtime.ts";
import type { RequirementDisclosure } from "./package-manager.ts";
import { expandPromptTemplate, type PromptTemplate } from "./prompt-templates.ts";
import type { ResourceExtensionPaths, ResourceLoader } from "./resource-loader.ts";
import { runOptionalExtensionLifecycle } from "./optional-extension-lifecycle.ts";
import type {
  ProjectWriteAuthority,
  ProjectWriteConsentProvider,
} from "./project-write-authority.ts";
import { composeSessionPrompt, readSessionPromptSwitches } from "./session-prompt.ts";
import { dumpPrompt } from "./prompt-dump.ts";
import type {
  BranchSummaryEntry,
  CompactionEntry,
  SessionEntry,
  SessionManager,
} from "./session-manager.ts";
import {
  CURRENT_SESSION_VERSION,
  getLatestCompactionEntry,
  type SessionHeader,
} from "./session-manager.ts";
import type { SettingsManager } from "./settings-manager.ts";
import { findUnknownSlashCommand, type SlashCommandInfo } from "./slash-commands.ts";
import { createSyntheticSourceInfo, type SourceInfo } from "./source-info.ts";
import { type BuildSystemPromptOptions, buildSystemPrompt } from "./system-prompt.ts";
import { type BashOperations, createLocalBashOperations } from "./tools/bash.ts";
import {
  createAllToolDefinitions,
  createAskUserToolDefinition,
  createSubagentToolDefinition,
  type AskUserToolAdapter,
  type SubagentToolAdapter,
} from "./tools/index.ts";
import { createToolDefinitionFromAgentTool } from "./tools/tool-definition-wrapper.ts";
import { addUsageToTotals, createUsageTotals } from "./usage-totals.ts";
import {
  boundToolResultDetails,
  boundToolResultText,
  condenseMcpToolResult,
  condenseOversizedToolResult,
  condenseToolResult,
  condenseWebToolResult,
  condenseMysqlToolResult,
  condenseSwaggerToolResult,
  createToolResultSessionLedger,
  estimateToolResultTokens,
  normalizeToolResultText,
  readToolResultLimits,
  toolResultTruncationNote,
  ToolResultReadCache,
  ToolResultStateStore,
  type ToolResultLedgerEntry,
  type ToolResultSessionLedger,
} from "./tool-results.ts";

// ============================================================================
// Skill Block Parsing
// ============================================================================

/** Parsed skill block from a user message */
export interface ParsedSkillBlock {
  name: string;
  location: string;
  content: string;
  userMessage: string | undefined;
}

/**
 * Parse a skill block from message text.
 * Returns null if the text doesn't contain a skill block.
 */
export function parseSkillBlock(text: string): ParsedSkillBlock | null {
  const match = text.match(
    /^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/,
  );
  if (!match) return null;
  const [name, location, content] = [match[1], match[2], match[3]];
  if (name === undefined || location === undefined || content === undefined) return null;
  return {
    name,
    location,
    content,
    userMessage: match[4]?.trim() || undefined,
  };
}

/** Session-specific events that extend the core AgentEvent */
export type AgentSessionEvent =
  | Exclude<AgentEvent, { type: "agent_end" }>
  | {
      type: "agent_end";
      messages: AgentMessage[];
      willRetry: boolean;
    }
  | { type: "agent_settled" }
  | {
      type: "queue_update";
      steering: readonly string[];
      followUp: readonly string[];
    }
  | { type: "prompt_cache_audit"; summary: PromptCacheAuditSummary; notify: boolean }
  | { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
  | {
      type: "compaction_promotion";
      reason: "threshold" | "overflow";
      previousModel: Model<Api>;
      model: Model<Api>;
    }
  | { type: "entry_appended"; entry: SessionEntry }
  | { type: "session_info_changed"; name: string | undefined }
  | { type: "thinking_level_changed"; level: ThinkingLevel }
  | {
      type: "compaction_end";
      reason: "manual" | "threshold" | "overflow";
      result: CompactionResult | undefined;
      aborted: boolean;
      willRetry: boolean;
      errorMessage?: string;
    }
  | {
      type: "auto_retry_start";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
    }
  | { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
  | {
      type: "summarization_retry_scheduled";
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      errorMessage: string;
    }
  | { type: "summarization_retry_attempt_start"; source: "branchSummary" }
  | {
      type: "summarization_retry_attempt_start";
      source: "compaction";
      reason: "manual" | "threshold" | "overflow";
    }
  | { type: "summarization_retry_finished" }
  | { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
  | { type: "bash_execution_update"; id?: string; delta: string }
  | { type: "checkpoint_snapshot_failed"; diagnostic: CheckpointSnapshotFailureDiagnostic };

/** Listener function for agent session events */
export type AgentSessionEventListener = (event: AgentSessionEvent) => void;

// ============================================================================
// Types
// ============================================================================

function withoutDeletedHeaders(
  headers: ProviderHeaders | undefined,
): Record<string, string> | undefined {
  return headers
    ? Object.fromEntries(
        Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== null),
      )
    : undefined;
}

function isCheckpointMutation(toolName: string): boolean {
  return toolName === "write" || toolName === "edit" || toolName === "bash";
}

export interface AgentSessionConfig {
  agent: Agent;
  sessionManager: SessionManager;
  settingsManager: SettingsManager;
  cwd: string;
  /** Resource loader for extensions, skills, prompts, themes, context files, and system prompt */
  resourceLoader: ResourceLoader;
  /** SDK custom tools registered outside extensions */
  customTools?: ToolDefinition[];
  /** Package-owned executor for the built-in `agent` tool. No extension loader is required. */
  subagentToolAdapter?: SubagentToolAdapter;
  /** Package-owned overlay adapter for `ask_user`. No extension loader is required. */
  askUserToolAdapter?: AskUserToolAdapter;
  /** Canonical model/auth runtime used by coding-agent internals. */
  modelRuntime: ModelRuntime;
  /** Initial active built-in tool names. Default: [read, bash, edit, write] */
  initialActiveToolNames?: string[];
  /** Optional allowlist of tool names. When provided, only these tool names are exposed. */
  allowedToolNames?: string[];
  /** Optional denylist of tool names. When provided, these tool names are not exposed. */
  excludedToolNames?: string[];
  /**
   * Override base tools (useful for custom runtimes).
   *
   * These are synthesized into minimal ToolDefinitions internally so AgentSession can keep
   * a definition-first registry even when callers provide plain AgentTool instances.
   */
  baseToolsOverride?: Record<string, AgentTool>;
  /** Mutable ref used by Agent to access the current ExtensionRunner */
  extensionRunnerRef?: { current?: ExtensionRunner };
  /** Session start event metadata emitted when extensions bind to this runtime. */
  sessionStartEvent?: SessionStartEvent;
  /** Host-owned provider authentication exposed without credential access. */
  providerAuth?: ProviderAuthHost;
  /** Session-owned admission policy for final provider-bound context. */
  contextAppendAdmission?: ContextAppendAdmission;
  /** Credential-free permission approval transaction host. */
  permissionApprovalHost?: PermissionApprovalHost;
  permissionAuthorityService?: PermissionAuthorityService;
  /** Host-owned process and state capabilities for automatic checkpoints. */
  checkpointHost?: CheckpointLifecycleHost;
  /** Optional host consent applied inside built-in edit transactions. */
  projectWriteAuthority?: ProjectWriteConsentProvider;
  /** Product state root used by core tool-result policy. */
  agentDir?: string;
}

export type { ContextRuntimeSnapshot } from "./context-runtime-snapshot.ts";

function freezeContextRuntimeValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || typeof value !== "object" || seen.has(value)) return value;
  seen.add(value);
  for (const key of Reflect.ownKeys(value))
    freezeContextRuntimeValue(Reflect.get(value, key), seen);
  return Object.freeze(value);
}

export interface ExtensionBindings {
  uiContext?: ExtensionUIContext;
  mode?: ExtensionMode;
  commandContextActions?: ExtensionCommandContextActions;
  abortHandler?: () => void;
  shutdownHandler?: ShutdownHandler;
  onError?: ExtensionErrorListener;
}

/** Options for AgentSession.prompt() */
export interface PromptOptions {
  /** Whether to expand file-based prompt templates (default: true) */
  expandPromptTemplates?: boolean;
  /** Image attachments */
  images?: ImageContent[];
  /** When streaming, how to queue the message: "steer" (interrupt) or "followUp" (wait). Required if streaming. */
  streamingBehavior?: "steer" | "followUp";
  /** Source of input for extension input event handlers. Defaults to "interactive". */
  source?: InputSource;
  /** Internal hook used by RPC mode to observe prompt preflight acceptance or rejection. */
  preflightResult?: (success: boolean) => void;
}

/** Result from cycleModel() */
export interface ModelCycleResult {
  model: Model<Api>;
  thinkingLevel: ThinkingLevel;
}

/** Session statistics for /session command */
export interface SessionStats {
  sessionFile: string | undefined;
  sessionId: string;
  userMessages: number;
  assistantMessages: number;
  toolCalls: number;
  toolResults: number;
  totalMessages: number;
  tokens: {
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
    total: number;
  };
  cost: number;
  contextUsage?: ContextUsage;
}

interface ToolDefinitionEntry {
  definition: ToolDefinition;
  sourceInfo: SourceInfo;
}

function estimateMessagesTokens(messages: AgentMessage[]): number {
  let tokens = 0;
  for (const message of messages) {
    tokens += estimateTokens(message);
  }
  return tokens;
}

// ============================================================================
// Constants
// ============================================================================

/** Standard thinking levels */
const THINKING_LEVELS: ThinkingLevel[] = ["off", "minimal", "low", "medium", "high"];

// ============================================================================
// AgentSession Class
// ============================================================================

type PendingUserMessage = {
  readonly message: AgentMessage;
  readonly order: number;
  readonly text: string;
};

export class AgentSession {
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;

  // Event subscription state
  private unsubscribeAgent?: (() => void) | undefined;
  private eventListeners: AgentSessionEventListener[] = [];
  private isAgentRunActive = false;
  private idleWaitPromise: Promise<void> | undefined;
  private resolveIdleWait: (() => void) | undefined;

  /** Tracks pending steering messages for UI display and exact queue mutation. */
  private steeringMessages: PendingUserMessage[] = [];
  /** Tracks pending follow-up messages for UI display and exact queue mutation. */
  private followUpMessages: PendingUserMessage[] = [];
  private nextQueueOrder = 0;
  /** Messages queued to be included with the next user prompt as context ("asides"). */
  private pendingNextTurnMessages: CustomMessage[] = [];

  // Compaction state
  private compactionAbortController: AbortController | undefined = undefined;
  private autoCompactionAbortController: AbortController | undefined = undefined;
  private overflowRecoveryAttempted = false;
  private readonly contextTurnPolicy = new ContextTurnPolicy();

  // Branch summarization state
  private branchSummaryAbortController: AbortController | undefined = undefined;

  // Retry state
  private retryAbortController: AbortController | undefined = undefined;
  private retryAttemptValue = 0;

  // Bash execution state
  private readonly bashAbortControllers = new Set<AbortController>();
  private pendingBashMessages: BashExecutionMessage[] = [];

  // Extension system
  private extensionRunnerValue!: ExtensionRunner;
  private turnIndex = 0;

  private resourceLoaderValue: ResourceLoader;
  private customTools: ToolDefinition[];
  private readonly subagentToolAdapter: SubagentToolAdapter | undefined;
  private readonly askUserToolAdapter: AskUserToolAdapter | undefined;
  private baseToolDefinitions: Map<string, ToolDefinition> = new Map();
  private cwd: string;
  private extensionRunnerRef?: { current?: ExtensionRunner } | undefined;
  private initialActiveToolNames?: string[] | undefined;
  private allowedToolNames?: Set<string> | undefined;
  private excludedToolNames?: Set<string> | undefined;
  private baseToolsOverride?: Record<string, AgentTool> | undefined;
  private sessionStartEvent: SessionStartEvent;
  private extensionUIContext?: ExtensionUIContext;
  private extensionMode: ExtensionMode = "print";
  private extensionCommandContextActions?: ExtensionCommandContextActions;
  private extensionAbortHandler?: () => void;
  private extensionShutdownHandler?: ShutdownHandler;
  private extensionErrorListener?: ExtensionErrorListener;
  private extensionErrorUnsubscriber?: (() => void) | undefined;
  /** Provider ids registered through the extension binding, so reload can
   *  unregister the ones a removed/disabled extension leaves behind. */
  private readonly extensionProviderIds = new Set<string>();
  private readonly providerAuth: ProviderAuthHost | undefined;
  private readonly contextAppendAdmission: ContextAppendAdmission | undefined;
  private readonly permissionApprovalHost: PermissionApprovalHost | undefined;
  private readonly permissionAuthorityService: PermissionAuthorityService | undefined;

  private modelRuntimeValue: ModelRuntime;
  private agentDir: string;
  private readonly projectWriteAuthority: ProjectWriteAuthority;
  private readonly effortPreferences: EffortPreferences;
  private preferredThinkingLevel?: ThinkingLevel;
  private unsubscribeEffortPreferences?: (() => void) | undefined;
  private toolResultStateStore: ToolResultStateStore;
  private toolResultLedger: ToolResultSessionLedger = createToolResultSessionLedger();
  private toolResultReadCache = new ToolResultReadCache();
  private readonly toolResultRedactor: ToolResultRedactor;
  private readonly cheapQueryHost: CheapQueryHost;
  private liveSideRequestPrefix: LiveSideRequestPrefix | undefined;
  private contextRuntimeSnapshot: ContextRuntimeSnapshot | undefined;
  private readonly checkpointLifecycle?: CheckpointLifecycle | undefined;

  // Tool registry for extension getTools/setTools
  private toolRegistry: Map<string, AgentTool> = new Map();
  private toolDefinitions: Map<string, ToolDefinitionEntry> = new Map();
  private toolPromptSnippets: Map<string, string> = new Map();
  private toolPromptGuidelines: Map<string, string[]> = new Map();

  // Base system prompt (without extension appends) - used to apply fresh appends each turn
  private baseSystemPrompt = "";
  private baseSystemPromptOptions!: BuildSystemPromptOptions;
  private systemPromptOverride?: string | undefined;

  constructor(config: AgentSessionConfig) {
    this.agent = config.agent;
    this.sessionManager = config.sessionManager;
    this.settingsManager = config.settingsManager;
    this.resourceLoaderValue = config.resourceLoader;
    this.customTools = config.customTools ?? [];
    this.cwd = config.cwd;
    this.modelRuntimeValue = config.modelRuntime;
    this.agentDir = config.agentDir ?? getAgentDir();
    const projectWriteConsent = config.projectWriteAuthority;
    this.projectWriteAuthority = {
      resolveTrust: () => ({
        projectRoot: this.cwd,
        projectTrusted: this.settingsManager.isProjectTrusted(),
      }),
      authorize: (request) => projectWriteConsent?.authorize(request) ?? { outcome: "allow" },
    };
    this.effortPreferences = new EffortPreferences({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });
    this.unsubscribeEffortPreferences = this.effortPreferences.onProfileChange({
      setThinkingLevel: (level) => {
        this.preferredThinkingLevel = level;
        this.setThinkingLevel(level);
      },
    });
    this.toolResultStateStore = new ToolResultStateStore(this.agentDir);
    this.toolResultRedactor = new ToolResultRedactor(this.agentDir);
    this.cheapQueryHost = createCheapQueryHost({
      enabled: () => process.env["SYPI_OFFLINE"] === undefined,
      getLivePrefix: () => this.liveSideRequestPrefix,
      complete: (prefix, context, options) =>
        this.modelRuntimeValue.completeSimple(prefix.model, context, options),
      getSignal: () => this.agent.signal,
      getSessionEntries: () => this.sessionManager.getEntries(),
      isUsingOAuth: (provider) => this.modelRuntimeValue.isUsingOAuth(provider),
      readBudgetUsd: () => {
        const value = readProfileBlock(
          {
            cwd: this.cwd,
            agentDir: this.agentDir,
            projectTrusted: this.settingsManager.isProjectTrusted(),
          },
          "loopguard",
        )?.["budgetUsd"];
        return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
      },
      redact: (text) => {
        const block = this.toolResultRedactor.apply({ content: [{ type: "text", text }] })
          .content[0];
        return block?.type === "text" ? block.text : "";
      },
    });
    this.extensionRunnerRef = config.extensionRunnerRef;
    this.subagentToolAdapter = config.subagentToolAdapter;
    this.askUserToolAdapter = config.askUserToolAdapter;
    this.providerAuth = config.providerAuth;
    this.contextAppendAdmission = config.contextAppendAdmission;
    this.permissionApprovalHost = config.permissionApprovalHost;
    this.permissionAuthorityService = config.permissionAuthorityService;
    this.checkpointLifecycle =
      config.checkpointHost === undefined
        ? undefined
        : new CheckpointLifecycle({
            ...config.checkpointHost,
            record: (data) =>
              this.sessionManager.appendCustomEntry(CHECKPOINT_SESSION_ENTRY_TYPE, data),
            onSnapshotFailure: (diagnostic) => {
              config.checkpointHost?.onSnapshotFailure?.(diagnostic);
              this.emit({ type: "checkpoint_snapshot_failed", diagnostic });
            },
            ...(config.checkpointHost.createStore === undefined
              ? {}
              : { createStore: config.checkpointHost.createStore }),
          });
    this.initialActiveToolNames = config.initialActiveToolNames;
    this.allowedToolNames = config.allowedToolNames ? new Set(config.allowedToolNames) : undefined;
    this.excludedToolNames = config.excludedToolNames
      ? new Set(config.excludedToolNames)
      : undefined;
    this.baseToolsOverride = config.baseToolsOverride;
    this.sessionStartEvent = config.sessionStartEvent ?? {
      type: "session_start",
      reason: "startup",
    };

    // Always subscribe to agent events for internal handling
    // (session persistence, extensions, auto-compaction, retry logic)
    this.unsubscribeAgent = this.agent.subscribe(this.handleAgentEvent);
    this.installAgentToolHooks();
    this.installAgentNextTurnRefresh();

    this.buildRuntime({
      ...(this.initialActiveToolNames === undefined
        ? {}
        : { activeToolNames: this.initialActiveToolNames }),
      includeAllExtensionTools: true,
    });
  }

  get modelRuntime(): ModelRuntime {
    return this.modelRuntimeValue;
  }

  /** Active host-resolved profile for interactive surfaces. */
  getActiveProfileName(): string {
    return resolveProfileName({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });
  }

  /** Per-session tool-result accounting. Payloads never leave the final result path. */
  getToolResultLedger(): readonly ToolResultLedgerEntry[] {
    return this.toolResultLedger.snapshot();
  }

  /** Final provider-bound context for the current request, if context assembly ran. */
  getContextRuntimeSnapshot(): ContextRuntimeSnapshot | undefined {
    return this.contextRuntimeSnapshot;
  }

  /** Capture exact provider input and cache affinity for later cache-safe side requests. */
  captureLiveSideRequestPrefix(
    model: Model<Api>,
    context: Context,
    options: {
      readonly sessionId: string | undefined;
      readonly cacheRetention: CacheRetention | undefined;
      readonly transport: Transport | undefined;
    },
  ): void {
    this.liveSideRequestPrefix = createLiveSideRequestPrefix(model, context, {
      providerCacheKey: options.sessionId,
      cacheRetention: options.cacheRetention,
      transport: options.transport,
    });
  }

  /** SDK context assembly calls this only after extension transforms and pair sanitization. */
  captureContextRuntimeSnapshot(messages: readonly AgentMessage[]): void {
    this.contextRuntimeSnapshot = freezeContextRuntimeValue({
      systemPrompt: this.agent.state.systemPrompt,
      systemPromptOptions: structuredClone(this.baseSystemPromptOptions),
      messages: structuredClone(messages),
    });
  }

  /** Apply mandatory context policy after optional extension transforms. */
  async applyContextTurnPolicy(messages: readonly AgentMessage[]): Promise<AgentMessage[]> {
    const usage = this.getContextUsage();
    const contextWindow = usage?.contextWindow ?? 0;
    const cutTokens =
      contextWindow > 0
        ? readCompactionCut(
            this.cwd,
            this.agentDir,
            this.settingsManager.isProjectTrusted(),
          ).cutTokens(contextWindow, this.model?.id ?? "")
        : undefined;
    const compaction = readProfileBlock(
      {
        cwd: this.cwd,
        agentDir: this.agentDir,
        projectTrusted: this.settingsManager.isProjectTrusted(),
      },
      "compaction",
    );
    return await this.contextTurnPolicy.apply({
      messages,
      usage,
      cutPercent:
        cutTokens === undefined || contextWindow <= 0 ? 100 : (cutTokens / contextWindow) * 100,
      truncateToolResults: compaction?.["truncateToolResults"] !== false,
      compactionPending:
        this.compactionAbortController !== undefined ||
        this.autoCompactionAbortController !== undefined,
      nudge: async () =>
        await this.sendCustomMessage({
          customType: COMPACTION_NUDGE_TYPE,
          content: COMPACTION_NUDGE_TEXT,
          display: false,
          details: undefined,
        }),
    });
  }

  /** Publish a serializable audit summary; source prompt content stays in the audit service. */
  publishPromptCacheAudit(summary: PromptCacheAuditSummary, notify: boolean): void {
    this.emit({ type: "prompt_cache_audit", summary, notify });
  }

  private async getRequiredRequestAuth(model: Model<Api>): Promise<{
    apiKey?: string;
    headers?: Record<string, string>;
    env?: Record<string, string>;
  }> {
    let result: AuthResult | undefined;
    try {
      result = await this.modelRuntimeValue.getAuth(model);
    } catch (error) {
      const cause = error instanceof Error ? error.cause : undefined;
      if (cause instanceof Error && cause.message === "authHeader requires a resolved API key") {
        throw new Error(formatNoApiKeyFoundMessage(model.provider), { cause: error });
      }
      throw error;
    }
    if (result && (result.auth.apiKey || result.auth.headers)) {
      const headers = withoutDeletedHeaders(result.auth.headers);
      return {
        ...(result.auth.apiKey === undefined ? {} : { apiKey: result.auth.apiKey }),
        ...(headers === undefined ? {} : { headers }),
        ...(result.env === undefined ? {} : { env: result.env }),
      };
    }

    const isOAuth = this.modelRuntimeValue.isUsingOAuth(model.provider);
    if (isOAuth) {
      throw new Error(
        `Authentication failed for "${model.provider}". ` +
          `Credentials may have expired or network is unavailable. ` +
          `Run '/login ${model.provider}' to re-authenticate.`,
      );
    }
    throw new Error(formatNoApiKeyFoundMessage(model.provider));
  }

  private async getSummarizationRequestAuth(model: Model<Api>): Promise<{
    apiKey?: string;
    headers?: Record<string, string>;
    env?: Record<string, string>;
  }> {
    if (this.agent.streamFunction === streamSimple) {
      return this.getRequiredRequestAuth(model);
    }

    try {
      const result = await this.modelRuntimeValue.getAuth(model);
      if (result === undefined) return {};
      const headers = withoutDeletedHeaders(result.auth.headers);
      return {
        ...(result.auth.apiKey === undefined ? {} : { apiKey: result.auth.apiKey }),
        ...(headers === undefined ? {} : { headers }),
        ...(result.env === undefined ? {} : { env: result.env }),
      };
    } catch {
      return {};
    }
  }

  /**
   * Install tool hooks once on the Agent instance.
   *
   * The callbacks read `this.extensionRunnerValue` at execution time, so extension reload swaps in the
   * new runner without reinstalling hooks. Extension-specific tool wrappers are still used to adapt
   * registered tool execution to the extension context. Tool call and tool result interception now
   * happens here instead of in wrappers.
   */
  private installAgentToolHooks(): void {
    this.agent.beforeToolCall = async ({ toolCall, args }) => {
      const runner = this.extensionRunnerValue;
      if (!runner.hasHandlers("tool_call")) {
        return undefined;
      }

      try {
        return await runner.emitToolCall({
          type: "tool_call",
          toolName: toolCall.name,
          toolCallId: toolCall.id,
          input: args as Record<string, unknown>,
        });
      } catch (err) {
        if (err instanceof Error) {
          throw err;
        }
        throw new Error(`Extension failed, blocking execution: ${String(err)}`, { cause: err });
      }
    };

    // Installed unconditionally, unlike the hooks above: an authority that is only present when
    // some extension asked for it is one an extension can also take away. Deciders are registered
    // into it; with none registered it authorizes everything and still writes the record.
    this.agent.authorizeToolCall = async ({ toolCall, args }) => {
      const runner = this.extensionRunnerValue;
      const ctx = runner.createContext();
      const interactive = ctx.hasUI;
      return await runner.authorizeToolCall({
        tool: toolCall.name,
        toolCallId: toolCall.id,
        args: (args ?? {}) as Record<string, unknown>,
        cwd: ctx.cwd,
        projectTrusted: ctx.isProjectTrusted(),
        ...(interactive
          ? { prompt: async (title, options) => await ctx.ui.select(title, [...options]) }
          : {}),
        notify: (message, level) => {
          if (interactive) ctx.ui.notify(message, level);
        },
      });
    };

    this.agent.afterToolCall = async ({ toolCall, args, result, isError }) => {
      const runner = this.extensionRunnerValue;
      const authorityContext = runner.createContext();
      const originalContent = Array.isArray(result.content) ? result.content : [];
      const event = {
        type: "tool_result",
        toolName: toolCall.name,
        toolCallId: toolCall.id,
        input: args as Record<string, unknown>,
        content: originalContent,
        details: result.details,
        isError,
        ...(result.usage === undefined ? {} : { usage: result.usage }),
      } as const;
      const hookResult = runner.hasHandlers("tool_result")
        ? await runner.emitToolResult(event)
        : undefined;
      const extensionResult = {
        content: hookResult?.content ?? originalContent,
        details: hookResult?.details ?? result.details,
        usage: hookResult?.usage ?? result.usage,
      };
      const finalResult = this.applyFinalToolResultPolicy({
        toolName: toolCall.name,
        toolInput: args as Record<string, unknown>,
        content: extensionResult.content,
        details: extensionResult.details,
        // Execution status is host-owned. Optional result hooks may shape content,
        // but cannot turn a failed execution into a success for later core policy.
        isError,
        originalContent,
      });

      const armedQuarantine = this.permissionAuthorityService?.armToolResult(
        toolCall.name,
        isError === true,
        authorityContext.isProjectTrusted(),
      );
      if (armedQuarantine) {
        const state = this.permissionAuthorityService?.quarantineState();
        this.sessionManager.appendCustomEntry(
          "sypi.taint",
          state?.source === undefined ? { tainted: true } : state,
        );
      }

      if (!isError && isCheckpointMutation(toolCall.name)) {
        const entryId = lastSessionEntryId(this.sessionManager.getEntries());
        await this.checkpointLifecycle?.onSuccessfulToolResult({
          cwd: authorityContext.cwd,
          trigger: deriveIntentLabel(toolCall.name, args as Record<string, unknown>),
          ...(entryId === undefined ? {} : { entryId }),
        });
      }

      const terminate = this.pendingConversationRewind !== undefined;
      if (!hookResult && !finalResult.changed && !terminate) return undefined;

      return {
        content: finalResult.content,
        details: finalResult.details,
        isError,
        ...(extensionResult.usage === undefined ? {} : { usage: extensionResult.usage }),
        terminate,
      };
    };
  }

  private applyFinalToolResultPolicy(input: {
    toolName: string;
    toolInput: Readonly<Record<string, unknown>>;
    content: readonly (TextContent | ImageContent)[];
    details: unknown;
    isError: boolean;
    originalContent: readonly (TextContent | ImageContent)[];
  }): { content: (TextContent | ImageContent)[]; details: unknown; changed: boolean } {
    const redaction = this.toolResultRedactor.apply({ content: input.content });
    const limits = readToolResultLimits({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });
    const textParts = redaction.content.filter((item): item is TextContent => item.type === "text");
    const receivedText = textParts.length === 1 ? textParts[0]?.text : undefined;
    const condensationText =
      textParts.length === 1 || textParts.length === redaction.content.length
        ? textParts.map((item) => item.text).join("\n")
        : undefined;
    const condensation = (() => {
      if (condensationText === undefined) return undefined;
      const specialized =
        condenseToolResult(input.toolName, condensationText, input.isError, limits) ??
        (input.toolName === "mcp" && input.toolInput["op"] === "call"
          ? condenseMcpToolResult(input.toolName, condensationText, limits)
          : undefined) ??
        condenseMysqlToolResult(input.toolName, condensationText, limits) ??
        condenseSwaggerToolResult(input.toolName, condensationText, limits) ??
        condenseWebToolResult(input.toolName, condensationText, limits);
      const generic = condenseOversizedToolResult(
        input.toolName,
        specialized?.text ?? condensationText,
      );
      if (specialized === undefined) return generic;
      if (generic === undefined) return specialized;
      return {
        text: generic.text,
        lossy: specialized.lossy || generic.lossy,
        notes: [...specialized.notes, ...generic.notes],
      };
    })();
    let condensationChanged = false;
    let condensationSpillPath: string | undefined;
    const policyContent: readonly (TextContent | ImageContent)[] = (() => {
      if (condensation === undefined || condensationText === undefined) return redaction.content;
      condensationChanged = true;
      let text = condensation.text;
      if (condensation.lossy) {
        if (Buffer.byteLength(condensationText, "utf8") > limits.hardResultBytes) {
          condensationSpillPath = this.toolResultStateStore.write(condensationText);
        }
        text = `${text}\n${toolResultTruncationNote(
          condensationText,
          text,
          condensation.notes,
          condensationSpillPath,
        )}`;
      }
      return redaction.content
        .filter((item) => item.type !== "text" || item === textParts[0])
        .map((item) => (item === textParts[0] ? { type: "text", text } : item));
    })();
    let textBounded = false;
    let textNormalized = false;
    let readCacheChanged = false;
    const content = policyContent.map((item): TextContent | ImageContent => {
      if (item.type !== "text") return item;
      const original = item.text;
      const normalized = normalizeToolResultText(original, input.isError);
      if (normalized !== original) textNormalized = true;
      const cached =
        receivedText === undefined
          ? undefined
          : this.toolResultReadCache.apply({
              toolName: input.toolName,
              isError: input.isError,
              text: normalized,
              input: input.toolInput,
            });
      if (cached !== undefined) readCacheChanged = true;
      const policyText = cached ?? normalized;
      let spillPath: string | undefined;
      const bounded = boundToolResultText(policyText, limits.hardResultBytes, (removedBytes) => {
        spillPath ??= this.toolResultStateStore.write(policyText);
        const recovery =
          spillPath === undefined ? "re-run with narrower output" : `full output: ${spillPath}`;
        return `\n[sypi: ${removedBytes} bytes elided; ${recovery}]\n`;
      });
      if (!bounded.bounded) return policyText === original ? item : { ...item, text: policyText };
      textBounded = true;
      return { ...item, text: bounded.text };
    });
    const boundedDetails = boundToolResultDetails(input.details, limits.hardDetailsBytes);
    const originalText = input.originalContent
      .filter((item): item is TextContent => item.type === "text")
      .map((item) => item.text)
      .join("\n");
    const finalText = content
      .filter((item): item is TextContent => item.type === "text")
      .map((item) => item.text)
      .join("\n");
    this.toolResultLedger.record({
      toolName: input.toolName,
      originalTokens: estimateToolResultTokens(originalText),
      finalTokens: estimateToolResultTokens(finalText),
      lossy: textBounded || boundedDetails.bounded || originalText !== finalText,
    });
    return {
      content,
      details: boundedDetails.details,
      changed:
        redaction.changed ||
        condensationChanged ||
        readCacheChanged ||
        textNormalized ||
        textBounded ||
        boundedDetails.bounded,
    };
  }

  private installAgentNextTurnRefresh(): void {
    const previousPrepareNextTurnWithContext =
      this.agent.prepareNextTurnWithContext ??
      (this.agent.prepareNextTurn
        ? async (turn: PrepareNextTurnContext, signal?: AbortSignal) =>
            await this.agent.prepareNextTurn?.(signal)
        : undefined);
    this.agent.prepareNextTurnWithContext = async (turn, signal) => {
      const previousSnapshot = await previousPrepareNextTurnWithContext?.(turn, signal);
      const previousContext = previousSnapshot?.context ?? turn.context;

      return {
        ...previousSnapshot,
        context: {
          ...previousContext,
          systemPrompt: this.systemPromptOverride ?? this.baseSystemPrompt,
          tools: this.agent.state.tools.slice(),
        },
        model: this.agent.state.model,
        thinkingLevel: this.agent.state.thinkingLevel,
      };
    };
  }

  // =========================================================================
  // Event Subscription
  // =========================================================================

  /** Emit an event to all listeners */
  private emit(event: AgentSessionEvent): void {
    for (const l of this.eventListeners) {
      l(event);
    }
  }

  private emitQueueUpdate(): void {
    this.emit({
      type: "queue_update",
      steering: this.steeringMessages.map((entry) => entry.text),
      followUp: this.followUpMessages.map((entry) => entry.text),
    });
  }

  private getIdleWaitPromise(): Promise<void> {
    if (!this.idleWaitPromise) {
      this.idleWaitPromise = new Promise((resolve) => {
        this.resolveIdleWait = resolve;
      });
    }
    return this.idleWaitPromise;
  }

  private resolveIdleWaitIfIdle(): void {
    if (this.isAgentRunActive || !this.resolveIdleWait) {
      return;
    }
    const resolve = this.resolveIdleWait;
    this.idleWaitPromise = undefined;
    this.resolveIdleWait = undefined;
    resolve();
  }

  private async emitAgentSettled(): Promise<void> {
    this.isAgentRunActive = false;
    try {
      await this.extensionRunnerValue.emit({ type: "agent_settled" });
      this.emit({ type: "agent_settled" });
    } finally {
      this.resolveIdleWaitIfIdle();
    }
  }

  // Track last assistant message for auto-compaction check
  private lastAssistantMessage: AssistantMessage | undefined = undefined;
  private pendingConversationRewind: string | undefined;

  /** Internal handler for agent events - shared by subscribe and reconnect */
  private handleAgentEvent = async (event: AgentEvent): Promise<void> => {
    // When a user message starts, check if it's from either queue and remove it BEFORE emitting
    // This ensures the UI sees the updated queue state
    if (event.type === "message_start" && event.message.role === "user") {
      this.overflowRecoveryAttempted = false;
      const messageText = contentText(event.message.content, "");
      if (messageText) {
        const steeringIndex = this.steeringMessages.findIndex(
          (entry) => entry.message === event.message,
        );
        if (steeringIndex !== -1) {
          this.steeringMessages.splice(steeringIndex, 1);
          this.emitQueueUpdate();
        } else {
          const followUpIndex = this.followUpMessages.findIndex(
            (entry) => entry.message === event.message,
          );
          if (followUpIndex !== -1) {
            this.followUpMessages.splice(followUpIndex, 1);
            this.emitQueueUpdate();
          }
        }
      }
    }

    // Emit to extensions first
    await this.emitExtensionEvent(event);

    // Notify all listeners
    this.emit(
      event.type === "agent_end"
        ? { ...event, willRetry: this.willRetryAfterAgentEnd(event) }
        : event,
    );

    // Handle session persistence
    if (event.type === "message_end") {
      // Check if this is a custom message from extensions
      if (event.message.role === "custom") {
        // Persist as CustomMessageEntry
        this.sessionManager.appendCustomMessageEntry(
          event.message.customType,
          event.message.content,
          event.message.display,
          event.message.details,
        );
      } else if (
        event.message.role === "user" ||
        event.message.role === "assistant" ||
        event.message.role === "toolResult"
      ) {
        // Regular LLM message - persist as SessionMessageEntry
        this.sessionManager.appendMessage(event.message);
      }
      // Other message types (bashExecution, compactionSummary, branchSummary) are persisted elsewhere

      // Track assistant message for auto-compaction (checked on agent_end)
      if (event.message.role === "assistant") {
        this.lastAssistantMessage = event.message;

        const assistantMsg = event.message as AssistantMessage;
        if (assistantMsg.usage !== undefined) {
          this.sessionManager.appendTokenUsage(
            assistantMsg.provider,
            assistantMsg.model,
            assistantMsg.usage,
          );
        }
        if (assistantMsg.stopReason !== "error") {
          this.overflowRecoveryAttempted = false;
        }

        // Reset retry counter immediately on successful assistant response
        // This prevents accumulation across multiple LLM calls within a turn
        if (assistantMsg.stopReason !== "error" && this.retryAttemptValue > 0) {
          this.sessionManager.appendRetry(
            assistantMsg.provider,
            assistantMsg.model,
            this.retryAttemptValue,
            "succeeded",
          );
          this.emit({
            type: "auto_retry_end",
            success: true,
            attempt: this.retryAttemptValue,
          });
          this.retryAttemptValue = 0;
        }
      }
    }

    if (event.type === "agent_end") {
      await this.applyPendingConversationRewind();
    }
  };

  private async applyPendingConversationRewind(): Promise<void> {
    const targetId = this.pendingConversationRewind;
    this.pendingConversationRewind = undefined;
    if (targetId === undefined) return;
    await this.navigateTree(targetId, { summarize: false }, true);
  }

  private willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
    const settings = this.settingsManager.getRetrySettings();
    if (!settings.enabled || this.retryAttemptValue >= settings.maxRetries) {
      return false;
    }

    for (let i = event.messages.length - 1; i >= 0; i--) {
      const message = event.messages[i];
      if (message?.role === "assistant") {
        return this.isRetryableError(message as AssistantMessage);
      }
    }
    return false;
  }

  /** Find the last assistant message in agent state (including aborted ones) */
  private findLastAssistantMessage(): AssistantMessage | undefined {
    const messages = this.agent.state.messages;
    for (let i = messages.length - 1; i >= 0; i--) {
      const msg = messages[i];
      if (msg?.role === "assistant") {
        return msg as AssistantMessage;
      }
    }
    return undefined;
  }

  private replaceMessageInPlace(target: AgentMessage, replacement: AgentMessage): void {
    // Agent-core stores the finalized message object in its state before emitting message_end.
    // SessionManager persistence happens later in handleAgentEvent() with event.message.
    // Mutating this object in place keeps agent state, later turn/agent events, listeners,
    // and the eventual SessionManager.appendMessage(event.message) persistence in sync.
    if (target === replacement) {
      return;
    }

    const targetRecord = target as unknown as Record<string, unknown>;
    for (const key of Object.keys(targetRecord)) {
      delete targetRecord[key];
    }
    Object.assign(targetRecord, replacement);
  }

  private cleanAssistantOutput(message: AgentMessage): void {
    if (message.role !== "assistant") return;
    if (
      !readOutputCleanerEnabled({
        cwd: this.cwd,
        agentDir: this.agentDir,
        projectTrusted: this.settingsManager.isProjectTrusted(),
      })
    ) {
      return;
    }
    const content = cleanAssistantContent(message.content);
    if (content === undefined) return;
    this.replaceMessageInPlace(message, { ...message, content } as AgentMessage);
  }

  /** Emit extension events based on agent events */
  private async emitExtensionEvent(event: AgentEvent): Promise<void> {
    if (event.type === "agent_start") {
      this.turnIndex = 0;
      await this.extensionRunnerValue.emit({ type: "agent_start" });
    } else if (event.type === "agent_end") {
      await this.extensionRunnerValue.emit({ type: "agent_end", messages: event.messages });
    } else if (event.type === "turn_start") {
      await this.checkpointLifecycle?.onTurnStart(
        this.cwd,
        lastSessionEntryId(this.sessionManager.getEntries()),
      );
      const extensionEvent: TurnStartEvent = {
        type: "turn_start",
        turnIndex: this.turnIndex,
        timestamp: Date.now(),
      };
      await this.extensionRunnerValue.emit(extensionEvent);
    } else if (event.type === "turn_end") {
      const extensionEvent: TurnEndEvent = {
        type: "turn_end",
        turnIndex: this.turnIndex,
        message: event.message,
        toolResults: event.toolResults,
      };
      await this.extensionRunnerValue.emit(extensionEvent);
      this.turnIndex++;
    } else if (event.type === "message_start") {
      const extensionEvent: MessageStartEvent = {
        type: "message_start",
        message: event.message,
      };
      await this.extensionRunnerValue.emit(extensionEvent);
    } else if (event.type === "message_update") {
      const extensionEvent: MessageUpdateEvent = {
        type: "message_update",
        message: event.message,
        assistantMessageEvent: event.assistantMessageEvent,
      };
      await this.extensionRunnerValue.emit(extensionEvent);
    } else if (event.type === "message_end") {
      const extensionEvent: MessageEndEvent = {
        type: "message_end",
        message: event.message,
      };
      const replacement = await this.extensionRunnerValue.emitMessageEnd(extensionEvent);
      if (replacement) {
        // Untyped extension handlers can return messages with null/missing content;
        // normalize so it never enters agent state or session history.
        const normalized =
          (replacement.role === "user" ||
            replacement.role === "assistant" ||
            replacement.role === "toolResult" ||
            replacement.role === "custom") &&
          (replacement.content === null || replacement.content === undefined)
            ? ({ ...replacement, content: [] } as AgentMessage)
            : replacement;
        this.replaceMessageInPlace(event.message, normalized);
      }
      this.cleanAssistantOutput(event.message);
    } else if (event.type === "tool_execution_start") {
      const extensionEvent: ToolExecutionStartEvent = {
        type: "tool_execution_start",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
      };
      await this.extensionRunnerValue.emit(extensionEvent);
    } else if (event.type === "tool_execution_update") {
      const extensionEvent: ToolExecutionUpdateEvent = {
        type: "tool_execution_update",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
        partialResult: event.partialResult,
      };
      await this.extensionRunnerValue.emit(extensionEvent);
    } else if (event.type === "tool_execution_end") {
      const extensionEvent: ToolExecutionEndEvent = {
        type: "tool_execution_end",
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        result: event.result,
        isError: event.isError,
      };
      await this.extensionRunnerValue.emit(extensionEvent);
    }
  }

  /** Snapshot the outgoing tree after fork cancellation checks and before runtime replacement. */
  async checkpointBeforeFork(entryId: string): Promise<void> {
    await this.checkpointLifecycle?.onBeforeFork(this.cwd, entryId);
  }

  /**
   * Subscribe to agent events.
   * Session persistence is handled internally (saves messages on message_end).
   * Multiple listeners can be added. Returns unsubscribe function for this listener.
   */
  subscribe(listener: AgentSessionEventListener): () => void {
    this.eventListeners.push(listener);

    // Return unsubscribe function for this specific listener
    return () => {
      const index = this.eventListeners.indexOf(listener);
      if (index !== -1) {
        this.eventListeners.splice(index, 1);
      }
    };
  }

  /**
   * Temporarily disconnect from agent events.
   * User listeners are preserved and will receive events again after resubscribe().
   * Used internally during operations that need to pause event processing.
   */
  private disconnectFromAgent(): void {
    if (this.unsubscribeAgent) {
      this.unsubscribeAgent();
      this.unsubscribeAgent = undefined;
    }
  }

  /**
   * Reconnect to agent events after disconnectFromAgent().
   * Preserves all existing listeners.
   */
  private reconnectToAgent(): void {
    if (this.unsubscribeAgent) return; // Already connected
    this.unsubscribeAgent = this.agent.subscribe(this.handleAgentEvent);
  }

  /**
   * Remove all listeners and disconnect from agent.
   * Call this when completely done with the session.
   */
  dispose(): void {
    try {
      this.abortRetry();
      this.abortCompaction();
      this.abortBranchSummary();
      this.abortBash();
      this.agent.abort();
    } catch {
      // Dispose must succeed even if an abort hook throws.
    }

    this.extensionRunnerValue.invalidate(
      "This extension ctx is stale after session replacement or reload. Do not use a captured extension API or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
    );
    this.disconnectFromAgent();
    this.unsubscribeEffortPreferences?.();
    this.unsubscribeEffortPreferences = undefined;
    this.eventListeners = [];
    this.toolResultReadCache.clear();
    cleanupSessionResources(this.sessionId);
  }

  // =========================================================================
  // Read-only State Access
  // =========================================================================

  /** Full agent state */
  get state(): AgentState {
    return this.agent.state;
  }

  /** Current model (may be undefined if not yet selected) */
  get model(): Model<Api> | undefined {
    return this.agent.state.model;
  }

  /** Current thinking level */
  get thinkingLevel(): ThinkingLevel {
    return this.agent.state.thinkingLevel;
  }

  /** Whether the session is currently processing an agent run or post-run continuation. */
  get isStreaming(): boolean {
    return this.isAgentRunActive;
  }

  /** Whether the session has no active agent run, retry, auto-compaction, or queued continuation. */
  get isIdle(): boolean {
    return !this.isAgentRunActive;
  }

  /** Current effective system prompt (includes any per-turn extension modifications) */
  get systemPrompt(): string {
    return this.agent.state.systemPrompt;
  }

  /** Current retry attempt (0 if not retrying) */
  get retryAttempt(): number {
    return this.retryAttemptValue;
  }

  /**
   * Get the names of currently active tools.
   * Returns the names of tools currently set on the agent.
   */
  getActiveToolNames(): string[] {
    return this.agent.state.tools.map((t) => t.name);
  }

  /**
   * Get all configured tools with name, description, parameter schema, prompt guidelines, and source metadata.
   */
  getAllTools(): ToolInfo[] {
    return Array.from(this.toolDefinitions.values()).map(({ definition, sourceInfo }) => ({
      name: definition.name,
      description: definition.description,
      parameters: definition.parameters,
      ...(definition.promptGuidelines === undefined
        ? {}
        : { promptGuidelines: definition.promptGuidelines }),
      sourceInfo,
    }));
  }

  getToolDefinition(name: string): ToolDefinition | undefined {
    return this.toolDefinitions.get(name)?.definition;
  }

  /**
   * Set active tools by name.
   * Only tools in the registry can be enabled. Unknown tool names are ignored.
   * Also rebuilds the system prompt to reflect the new tool set.
   * Changes take effect on the next agent turn.
   */
  setActiveToolsByName(toolNames: string[]): void {
    this.replaceActiveToolsByName(toolNames);
  }

  private replaceActiveToolsByName(toolNames: readonly string[]): void {
    const tools: AgentTool[] = [];
    const validToolNames: string[] = [];
    for (const name of toolNames) {
      const tool = this.toolRegistry.get(name);
      if (tool) {
        tools.push(tool);
        validToolNames.push(name);
      }
    }
    this.agent.state.tools = tools;

    // Rebuild base system prompt with new tool set
    this.baseSystemPrompt = this.rebuildSystemPrompt(validToolNames);
    this.agent.state.systemPrompt = this.systemPromptOverride ?? this.baseSystemPrompt;
  }

  /** Whether compaction or branch summarization is currently running */
  get isCompacting(): boolean {
    return (
      this.autoCompactionAbortController !== undefined ||
      this.compactionAbortController !== undefined ||
      this.branchSummaryAbortController !== undefined
    );
  }

  /** All messages including custom types like BashExecutionMessage */
  get messages(): AgentMessage[] {
    return this.agent.state.messages;
  }

  /** Current steering mode */
  get steeringMode(): "all" | "one-at-a-time" {
    return this.agent.steeringMode;
  }

  /** Current follow-up mode */
  get followUpMode(): "all" | "one-at-a-time" {
    return this.agent.followUpMode;
  }

  /** Current session file path, or undefined if sessions are disabled */
  get sessionFile(): string | undefined {
    return this.sessionManager.getSessionFile();
  }

  /** Current session ID */
  get sessionId(): string {
    return this.sessionManager.getSessionId();
  }

  /** Current session display name, if set */
  get sessionName(): string | undefined {
    return this.sessionManager.getSessionName();
  }

  /** File-based prompt templates */
  get promptTemplates(): ReadonlyArray<PromptTemplate> {
    return this.resourceLoaderValue.getPrompts().prompts;
  }

  private normalizePromptSnippet(text: string | undefined): string | undefined {
    if (!text) return undefined;
    const oneLine = text
      .replace(/[\r\n]+/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    return oneLine.length > 0 ? oneLine : undefined;
  }

  private normalizePromptGuidelines(guidelines: string[] | undefined): string[] {
    if (!guidelines || guidelines.length === 0) {
      return [];
    }

    const unique = new Set<string>();
    for (const guideline of guidelines) {
      const normalized = guideline.trim();
      if (normalized.length > 0) {
        unique.add(normalized);
      }
    }
    return Array.from(unique);
  }

  private rebuildSystemPrompt(toolNames: string[]): string {
    const validToolNames = toolNames.filter((name) => this.toolRegistry.has(name));
    const toolSnippets: Record<string, string> = {};
    const promptGuidelines: string[] = [];
    for (const name of validToolNames) {
      const snippet = this.toolPromptSnippets.get(name);
      if (snippet) {
        toolSnippets[name] = snippet;
      }

      const toolGuidelines = this.toolPromptGuidelines.get(name);
      if (toolGuidelines) {
        promptGuidelines.push(...toolGuidelines);
      }
    }

    const loaderSystemPrompt = this.resourceLoaderValue.getSystemPrompt();
    const loaderAppendSystemPrompt = this.resourceLoaderValue.getAppendSystemPrompt();
    const appendSystemPrompt =
      loaderAppendSystemPrompt.length > 0 ? loaderAppendSystemPrompt.join("\n\n") : undefined;
    const loadedSkills = this.resourceLoaderValue.getSkills().skills;
    const loadedContextFiles = this.resourceLoaderValue.getAgentsFiles().agentsFiles;

    this.baseSystemPromptOptions = {
      cwd: this.cwd,
      skills: loadedSkills,
      contextFiles: loadedContextFiles,
      ...(loaderSystemPrompt === undefined ? {} : { customPrompt: loaderSystemPrompt }),
      ...(appendSystemPrompt === undefined ? {} : { appendSystemPrompt }),
      selectedTools: validToolNames,
      toolSnippets,
      promptGuidelines,
    };
    return buildSystemPrompt(this.baseSystemPromptOptions);
  }

  // =========================================================================
  // Prompting
  // =========================================================================

  private async runAgentPrompt(messages: AgentMessage | AgentMessage[]): Promise<void> {
    this.isAgentRunActive = true;
    try {
      await this.agent.prompt(messages);
      while (await this.handlePostAgentRun()) {
        await this.agent.continue();
      }
    } finally {
      this.systemPromptOverride = undefined;
      this.flushPendingBashMessages();
      await this.emitAgentSettled();
    }
  }

  private async handlePostAgentRun(): Promise<boolean> {
    const msg = this.lastAssistantMessage;
    this.lastAssistantMessage = undefined;
    if (!msg) {
      return false;
    }

    if (this.isRetryableError(msg) && (await this.prepareRetry(msg))) {
      return true;
    }

    if (msg.stopReason === "error" && this.retryAttemptValue > 0) {
      this.sessionManager.appendRetry(msg.provider, msg.model, this.retryAttemptValue, "failed");
      this.emit({
        type: "auto_retry_end",
        success: false,
        attempt: this.retryAttemptValue,
        ...(msg.errorMessage === undefined ? {} : { finalError: msg.errorMessage }),
      });
      this.retryAttemptValue = 0;
    }

    if (await this.checkCompaction(msg)) {
      return true;
    }

    // The agent loop drains both queues before emitting agent_end. Any messages
    // here were queued by agent_end extension handlers and need a continuation.
    return this.agent.hasQueuedMessages();
  }

  /**
   * Send a prompt to the agent.
   * - Handles extension commands (registered via pi.registerCommand) immediately, even during streaming
   * - Expands file-based prompt templates by default
   * - During streaming, queues via steer() or followUp() based on streamingBehavior option
   * - Validates model and API key before sending (when not streaming)
   * @throws Error if streaming and no streamingBehavior specified
   * @throws Error if no model selected or no API key available (when not streaming)
   */
  async prompt(text: string, options?: PromptOptions): Promise<void> {
    const expandPromptTemplates = options?.expandPromptTemplates ?? true;
    const preflightResult = options?.preflightResult;
    let messages: AgentMessage[] | undefined;

    try {
      // Handle extension commands first (execute immediately, even during streaming)
      // Extension commands manage their own LLM interaction via pi.sendMessage()
      if (expandPromptTemplates && text.startsWith("/")) {
        const coreProfileHandled = await this.tryExecuteCoreProfileCommand(text);
        if (coreProfileHandled) {
          preflightResult?.(true);
          return;
        }
        const handled = await this.tryExecuteExtensionCommand(text);
        if (handled) {
          // Extension command executed, no prompt to send
          preflightResult?.(true);
          return;
        }

        const registeredCommandNames = [
          ...this.extensionRunnerValue
            .getRegisteredCommands()
            .map((command) => command.invocationName),
          ...this.promptTemplates.map((template) => template.name),
        ];
        const unknownCommand = findUnknownSlashCommand(text, registeredCommandNames);
        if (unknownCommand !== undefined) {
          const hint =
            unknownCommand.suggestion === undefined
              ? " - check the name, or drop the leading / to send it as a message"
              : ` - did you mean /${unknownCommand.suggestion}?`;
          this.extensionRunnerValue
            .createContext()
            .ui.notify(`unknown command /${unknownCommand.name}${hint}`, "warning");
          preflightResult?.(true);
          return;
        }
      }

      // Emit input event for extension interception (before skill/template expansion)
      const inputSource = options?.source ?? "interactive";
      let currentText =
        inputSource === "interactive"
          ? cleanInteractiveInput(
              text,
              readInputFillerEnabled({
                cwd: this.cwd,
                agentDir: this.agentDir,
                projectTrusted: this.settingsManager.isProjectTrusted(),
              }),
            )
          : text;
      let currentImages = options?.images;
      if (this.extensionRunnerValue.hasHandlers("input")) {
        const inputResult = await this.extensionRunnerValue.emitInput(
          currentText,
          currentImages,
          inputSource,
          this.isStreaming ? options?.streamingBehavior : undefined,
        );
        if (inputResult.action === "handled") {
          preflightResult?.(true);
          return;
        }
        if (inputResult.action === "transform") {
          currentText = inputResult.text;
          currentImages = inputResult.images ?? currentImages;
        }
      }

      // Expand skill commands (/skill:name args) and prompt templates (/template args)
      let expandedText = currentText;
      if (expandPromptTemplates) {
        expandedText = this.expandSkillCommand(expandedText);
        expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);
      }

      // If streaming, queue via steer() or followUp() based on option
      if (this.isStreaming) {
        if (!options?.streamingBehavior) {
          throw new Error(
            "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
          );
        }
        if (options.streamingBehavior === "followUp") {
          await this.queueFollowUp(expandedText, currentImages);
        } else {
          await this.queueSteer(expandedText, currentImages);
        }
        preflightResult?.(true);
        return;
      }

      // Flush any pending bash messages before the new prompt
      this.flushPendingBashMessages();

      // Validate model
      if (!this.model) {
        throw new Error(formatNoModelSelectedMessage());
      }

      const hasConfiguredAuth =
        this.modelRuntimeValue.hasConfiguredAuth(this.model.provider) ||
        (await this.modelRuntimeValue.checkAuth(this.model.provider)) !== undefined;
      if (!hasConfiguredAuth) {
        const isOAuth = this.modelRuntimeValue.isUsingOAuth(this.model.provider);
        if (isOAuth) {
          throw new Error(
            `Authentication failed for "${this.model.provider}". ` +
              `Credentials may have expired or network is unavailable. ` +
              `Run '/login ${this.model.provider}' to re-authenticate.`,
          );
        }
        throw new Error(formatNoApiKeyFoundMessage(this.model.provider));
      }

      // Check if we need to compact before sending (catches aborted responses).
      // The user's new prompt is sent below, so do not call agent.continue() here.
      const lastAssistant = this.findLastAssistantMessage();
      if (lastAssistant) {
        await this.checkCompaction(lastAssistant, false);
      }

      // Build messages array (custom message if any, then user message)
      messages = [];

      // Add user message
      const userContent: (TextContent | ImageContent)[] = [{ type: "text", text: expandedText }];
      if (currentImages) {
        userContent.push(...currentImages);
      }
      messages.push({
        role: "user",
        content: userContent,
        timestamp: Date.now(),
      });

      // Inject any pending "nextTurn" messages as context alongside the user message
      for (const msg of this.pendingNextTurnMessages) {
        messages.push(msg);
      }
      this.pendingNextTurnMessages = [];

      const coreSystemPrompt = composeSessionPrompt(
        this.baseSystemPrompt,
        this.model.id,
        readSessionPromptSwitches({
          cwd: this.cwd,
          agentDir: this.agentDir,
          projectTrusted: this.settingsManager.isProjectTrusted(),
        }),
      );

      // Optional prompt hooks extend the package-owned prompt.
      const result = await this.extensionRunnerValue.emitBeforeAgentStart(
        expandedText,
        currentImages,
        coreSystemPrompt,
        this.baseSystemPromptOptions,
      );
      // Add all custom messages from extensions
      if (result?.messages) {
        for (const msg of result.messages) {
          messages.push({
            role: "custom",
            customType: msg.customType,
            // Untyped extensions can pass null/missing content; normalize at ingestion.
            content: msg.content ?? [],
            display: msg.display,
            details: msg.details,
            timestamp: Date.now(),
          });
        }
      }
      // Apply extension-modified system prompt, or retain core policy.
      if (result?.systemPrompt !== undefined) {
        this.systemPromptOverride = result.systemPrompt;
        this.agent.state.systemPrompt = result.systemPrompt;
      } else {
        this.systemPromptOverride = coreSystemPrompt;
        this.agent.state.systemPrompt = coreSystemPrompt;
      }
      dumpPrompt(
        `before_agent_start model=${this.model.id || "unknown"}`,
        this.agent.state.systemPrompt,
      );
    } catch (error) {
      preflightResult?.(false);
      throw error;
    }

    if (!messages) {
      return;
    }

    preflightResult?.(true);
    await this.runAgentPrompt(messages);
  }

  /** Own the direct profile switch before optional commands can register it. */
  private async tryExecuteCoreProfileCommand(text: string): Promise<boolean> {
    const match = /^\/profile(?:\s+([\s\S]*))?$/u.exec(text);
    if (match === null) return false;
    const name = match[1]?.trim();
    const context = this.extensionRunnerValue.createContext();
    if (name === undefined || name === "") {
      context.ui.notify("profile: open /settings profiles in interactive mode", "info");
      return true;
    }
    try {
      setActiveProfile(this.agentDir, name);
      context.ui.notify(`profile: ${name}`, "info");
      await this.reload();
    } catch (error) {
      context.ui.notify(error instanceof Error ? error.message : String(error), "error");
    }
    return true;
  }

  /**
   * Try to execute an extension command. Returns true if command was found and executed.
   */
  private async tryExecuteExtensionCommand(text: string): Promise<boolean> {
    // Parse command name and args
    const spaceIndex = text.indexOf(" ");
    const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
    const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1);

    const command = this.extensionRunnerValue.getCommand(commandName);
    if (!command) return false;

    // Get command context from extension runner (includes session control methods)
    const ctx = this.extensionRunnerValue.createCommandContext();

    try {
      await command.handler(args, ctx);
      return true;
    } catch (err) {
      // Emit error via extension runner
      this.extensionRunnerValue.emitError({
        extensionPath: `command:${commandName}`,
        event: "command",
        error: err instanceof Error ? err.message : String(err),
      });
      return true;
    }
  }

  /**
   * Expand skill commands (/skill:name args) to their full content.
   * Returns the expanded text, or the original text if not a skill command or skill not found.
   * Emits errors via extension runner if file read fails.
   */
  private expandSkillCommand(text: string): string {
    if (!text.startsWith("/skill:")) return text;

    const spaceIndex = text.indexOf(" ");
    const skillName = spaceIndex === -1 ? text.slice(7) : text.slice(7, spaceIndex);
    const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1).trim();

    const skill = this.resourceLoader.getSkills().skills.find((s) => s.name === skillName);
    if (!skill) return text; // Unknown skill, pass through

    try {
      const content = readFileSync(skill.filePath, "utf-8");
      const body = stripFrontmatter(content).trim();
      const skillBlock = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
      return args ? `${skillBlock}\n\n${args}` : skillBlock;
    } catch (err) {
      // Emit error like extension commands do
      this.extensionRunnerValue.emitError({
        extensionPath: skill.filePath,
        event: "skill_expansion",
        error: err instanceof Error ? err.message : String(err),
      });
      return text; // Return original on error
    }
  }

  /**
   * Queue a steering message while the agent is running.
   * Delivered after the current assistant turn finishes executing its tool calls,
   * before the next LLM call.
   * Expands skill commands and prompt templates. Errors on extension commands.
   * @param images Optional image attachments to include with the message
   * @throws Error if text is an extension command
   */
  async steer(text: string, images?: ImageContent[]): Promise<void> {
    // Check for extension commands (cannot be queued)
    if (text.startsWith("/")) {
      this.throwIfExtensionCommand(text);
    }

    // Expand skill commands and prompt templates
    let expandedText = this.expandSkillCommand(text);
    expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);

    await this.queueSteer(expandedText, images);
  }

  /**
   * Queue a follow-up message to be processed after the agent finishes.
   * Delivered only when agent has no more tool calls or steering messages.
   * Expands skill commands and prompt templates. Errors on extension commands.
   * @param images Optional image attachments to include with the message
   * @throws Error if text is an extension command
   */
  async followUp(text: string, images?: ImageContent[]): Promise<void> {
    // Check for extension commands (cannot be queued)
    if (text.startsWith("/")) {
      this.throwIfExtensionCommand(text);
    }

    // Expand skill commands and prompt templates
    let expandedText = this.expandSkillCommand(text);
    expandedText = expandPromptTemplate(expandedText, [...this.promptTemplates]);

    await this.queueFollowUp(expandedText, images);
  }

  /**
   * Internal: Queue a steering message (already expanded, no extension command check).
   */
  private async queueSteer(text: string, images?: ImageContent[]): Promise<void> {
    const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }
    const message = {
      role: "user",
      content,
      timestamp: Date.now(),
    } satisfies AgentMessage;
    this.steeringMessages.push({ message, order: this.nextQueueOrder++, text });
    this.emitQueueUpdate();
    this.agent.steer(message);
  }

  /**
   * Internal: Queue a follow-up message (already expanded, no extension command check).
   */
  private async queueFollowUp(text: string, images?: ImageContent[]): Promise<void> {
    const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }
    const message = {
      role: "user",
      content,
      timestamp: Date.now(),
    } satisfies AgentMessage;
    this.followUpMessages.push({ message, order: this.nextQueueOrder++, text });
    this.emitQueueUpdate();
    this.agent.followUp(message);
  }

  /**
   * Throw an error if the text is an extension command.
   */
  private throwIfExtensionCommand(text: string): void {
    const spaceIndex = text.indexOf(" ");
    const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
    const command = this.extensionRunnerValue.getCommand(commandName);

    if (command) {
      throw new Error(
        `Extension command "/${commandName}" cannot be queued. Use prompt() or execute the command when not streaming.`,
      );
    }
  }

  /**
   * Send a custom message to the session. Creates a CustomMessageEntry.
   *
   * Handles three cases:
   * - Streaming: queues message, processed when loop pulls from queue
   * - Not streaming + triggerTurn: appends to state/session, starts new turn
   * - Not streaming + no trigger: appends to state/session, no turn
   *
   * @param message Custom message with customType, content, display, details
   * @param options.triggerTurn If true and not streaming, triggers a new LLM turn
   * @param options.deliverAs Delivery mode: "steer", "followUp", or "nextTurn"
   */
  async sendCustomMessage<T = unknown>(
    message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
    options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
  ): Promise<void> {
    const appMessage = {
      role: "custom" as const,
      customType: message.customType,
      // Untyped extensions can pass null/missing content; normalize at ingestion.
      content: message.content ?? [],
      display: message.display,
      ...(message.details === undefined ? {} : { details: message.details }),
      timestamp: Date.now(),
    } satisfies CustomMessage<T>;
    if (options?.deliverAs === "nextTurn") {
      this.pendingNextTurnMessages.push(appMessage);
    } else if (this.isStreaming) {
      if (options?.deliverAs === "followUp") {
        this.agent.followUp(appMessage);
      } else {
        this.agent.steer(appMessage);
      }
    } else if (options?.triggerTurn) {
      await this.runAgentPrompt(appMessage);
    } else {
      this.agent.state.messages.push(appMessage);
      this.sessionManager.appendCustomMessageEntry(
        message.customType,
        message.content,
        message.display,
        message.details,
      );
      this.emit({ type: "message_start", message: appMessage });
      this.emit({ type: "message_end", message: appMessage });
    }
  }

  /**
   * Send a user message to the agent. Always triggers a turn.
   * When the agent is streaming, use deliverAs to specify how to queue the message.
   *
   * @param content User message content (string or content array)
   * @param options.deliverAs Delivery mode when streaming: "steer" or "followUp"
   */
  async sendUserMessage(
    content: string | (TextContent | ImageContent)[],
    options?: { deliverAs?: "steer" | "followUp" },
  ): Promise<void> {
    // Normalize content to text string + optional images
    let text: string;
    let images: ImageContent[] | undefined;

    if (typeof content === "string") {
      text = content;
    } else {
      const textParts: string[] = [];
      images = [];
      for (const part of content) {
        if (part.type === "text") {
          textParts.push(part.text);
        } else {
          images.push(part);
        }
      }
      text = textParts.join("\n");
      if (images.length === 0) images = undefined;
    }

    // Use prompt() with expandPromptTemplates: false to skip command handling and template expansion
    await this.prompt(text, {
      expandPromptTemplates: false,
      ...(options?.deliverAs === undefined ? {} : { streamingBehavior: options.deliverAs }),
      ...(images === undefined ? {} : { images }),
      source: "extension",
    });
  }

  /**
   * Clear all queued messages and return them.
   * Useful for restoring to editor when user aborts.
   * @returns Object with steering and followUp arrays
   */
  clearQueue(): { steering: string[]; followUp: string[] } {
    const steering = this.steeringMessages.map((entry) => entry.text);
    const followUp = this.followUpMessages.map((entry) => entry.text);
    this.steeringMessages = [];
    this.followUpMessages = [];
    this.agent.clearAllQueues();
    this.emitQueueUpdate();
    return { steering, followUp };
  }

  /** Number of pending messages (includes both steering and follow-up) */
  get pendingMessageCount(): number {
    return this.steeringMessages.length + this.followUpMessages.length;
  }

  /** Get pending steering messages (read-only) */
  getSteeringMessages(): readonly string[] {
    return this.steeringMessages.map((entry) => entry.text);
  }

  /** Get pending follow-up messages (read-only) */
  getFollowUpMessages(): readonly string[] {
    return this.followUpMessages.map((entry) => entry.text);
  }

  /** Remove the newest composer-owned message without touching extension-origin queue entries. */
  removeLastQueuedMessage(): { lane: "steer" | "followUp"; text: string } | undefined {
    const steering = this.steeringMessages.at(-1);
    const followUp = this.followUpMessages.at(-1);
    const lane =
      followUp !== undefined && (steering === undefined || followUp.order > steering.order)
        ? "followUp"
        : steering === undefined
          ? undefined
          : "steer";
    if (lane === undefined) return undefined;

    const entries = lane === "steer" ? this.steeringMessages : this.followUpMessages;
    const entry = entries.at(-1);
    if (entry === undefined) return undefined;
    const removed =
      lane === "steer"
        ? this.agent.removeSteeringMessage(entry.message)
        : this.agent.removeFollowUpMessage(entry.message);
    if (!removed) return undefined;
    entries.pop();
    this.emitQueueUpdate();
    return { lane, text: entry.text };
  }

  get resourceLoader(): ResourceLoader {
    return this.resourceLoaderValue;
  }

  async materializeOptionalPackage(receipt: RequirementDisclosure): Promise<void> {
    await this.resourceLoaderValue.materializeOptionalPackage(receipt);
  }

  /**
   * Abort current operation and wait for agent to become idle.
   */
  async abort(): Promise<void> {
    this.abortRetry();
    this.agent.abort();
    await this.waitForIdle();
  }

  async waitForIdle(): Promise<void> {
    if (this.isIdle) {
      return;
    }
    await this.getIdleWaitPromise();
  }

  // =========================================================================
  // Model Management
  // =========================================================================

  private async emitModelSelect(
    nextModel: Model<Api>,
    previousModel: Model<Api> | undefined,
    source: "set" | "cycle" | "restore",
  ): Promise<void> {
    if (modelsAreEqual(previousModel, nextModel)) return;
    await this.extensionRunnerValue.emit({
      type: "model_select",
      model: nextModel,
      previousModel,
      source,
    });
  }

  /**
   * Set model directly.
   * Validates that auth is configured, saves to session and settings.
   * @throws Error if no auth is configured for the model
   */
  async setModel(model: Model<Api>): Promise<void> {
    if (!(await this.modelRuntimeValue.checkAuth(model.provider))) {
      throw new Error(`No API key for ${model.provider}/${model.id}`);
    }

    const previousModel = this.model;
    const thinkingLevel = this.getThinkingLevelForModelSwitch();
    this.agent.state.model = model;
    this.sessionManager.appendModelChange(model.provider, model.id);
    this.settingsManager.setDefaultModelAndProvider(model.provider, model.id);

    // Re-clamp thinking level for new model's capabilities
    this.setThinkingLevel(thinkingLevel);

    await this.emitModelSelect(model, previousModel, "set");
  }

  /**
   * Cycle to next/previous model.
   * @param direction - "forward" (default) or "backward"
   * @returns The new model info, or undefined if only one model available
   */
  async cycleModel(
    direction: "forward" | "backward" = "forward",
  ): Promise<ModelCycleResult | undefined> {
    return this.cycleAvailableModel(direction);
  }

  private async cycleAvailableModel(
    direction: "forward" | "backward",
  ): Promise<ModelCycleResult | undefined> {
    const availableModels = await this.modelRuntimeValue.getAvailable();
    if (availableModels.length <= 1) return undefined;

    const currentModel = this.model;
    let currentIndex = availableModels.findIndex((m) => modelsAreEqual(m, currentModel));

    if (currentIndex === -1) currentIndex = 0;
    const len = availableModels.length;
    const nextIndex =
      direction === "forward" ? (currentIndex + 1) % len : (currentIndex - 1 + len) % len;
    const nextModel = availableModels[nextIndex];
    if (nextModel === undefined) return undefined;

    const thinkingLevel = this.getThinkingLevelForModelSwitch();
    this.agent.state.model = nextModel;
    this.sessionManager.appendModelChange(nextModel.provider, nextModel.id);
    this.settingsManager.setDefaultModelAndProvider(nextModel.provider, nextModel.id);

    // Re-clamp thinking level for new model's capabilities
    this.setThinkingLevel(thinkingLevel);

    await this.emitModelSelect(nextModel, currentModel, "cycle");

    return { model: nextModel, thinkingLevel: this.thinkingLevel };
  }

  // =========================================================================
  // Thinking Level Management
  // =========================================================================

  /**
   * Set thinking level.
   * Clamps to model capabilities based on available thinking levels.
   * Saves to session and settings only if the level actually changes.
   */
  setThinkingLevel(level: ThinkingLevel): void {
    const availableLevels = this.getAvailableThinkingLevels();
    const effectiveLevel = availableLevels.includes(level) ? level : this.clampThinkingLevel(level);

    // Only persist if actually changing
    const previousLevel = this.agent.state.thinkingLevel;
    const isChanging = effectiveLevel !== previousLevel;

    this.agent.state.thinkingLevel = effectiveLevel;

    if (isChanging) {
      this.sessionManager.appendThinkingLevelChange(effectiveLevel);
      if (this.supportsThinking() || effectiveLevel !== "off") {
        this.settingsManager.setDefaultThinkingLevel(effectiveLevel);
      }
      this.emit({ type: "thinking_level_changed", level: effectiveLevel });
      void this.extensionRunnerValue.emit({
        type: "thinking_level_select",
        level: effectiveLevel,
        previousLevel,
      });
    }
  }

  /** Save an explicit user choice in the active profile and apply it to this session. */
  setPreferredThinkingLevel(level: ThinkingLevel): void {
    this.preferredThinkingLevel = level;
    this.effortPreferences.write(level);
    this.setThinkingLevel(level);
  }

  /** Effective default thinking level for the active profile (stored choice or declared). */
  resolveEffortDefault(): ThinkingLevel | undefined {
    return this.effortPreferences.resolve();
  }

  /**
   * Cycle to next thinking level.
   * @returns New level, or undefined if model doesn't support thinking
   */
  cycleThinkingLevel(): ThinkingLevel | undefined {
    if (!this.supportsThinking()) return undefined;

    const levels = this.getAvailableThinkingLevels();
    const currentIndex = levels.indexOf(this.thinkingLevel);
    const nextIndex = (currentIndex + 1) % levels.length;
    const nextLevel = levels[nextIndex];
    if (nextLevel === undefined) return undefined;

    this.setThinkingLevel(nextLevel);
    return nextLevel;
  }

  /**
   * Get available thinking levels for current model.
   * The provider will clamp to what the specific model supports internally.
   */
  getAvailableThinkingLevels(): ThinkingLevel[] {
    if (!this.model) return THINKING_LEVELS;
    return getSupportedThinkingLevels(this.model) as ThinkingLevel[];
  }

  /**
   * Check if current model supports thinking/reasoning.
   */
  supportsThinking(): boolean {
    return !!this.model?.reasoning;
  }

  private getThinkingLevelForModelSwitch(explicitLevel?: ThinkingLevel): ThinkingLevel {
    if (explicitLevel !== undefined) {
      return explicitLevel;
    }
    if (this.preferredThinkingLevel !== undefined) {
      return this.preferredThinkingLevel;
    }
    // Model switches re-apply the stored or declared effort (the retired
    // extension's model_select handler); setThinkingLevel clamps below.
    const stored = this.effortPreferences.resolve();
    if (stored !== undefined) {
      return stored;
    }
    if (!this.supportsThinking()) {
      return this.settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL;
    }
    return this.thinkingLevel;
  }

  private clampThinkingLevel(level: ThinkingLevel): ThinkingLevel {
    return this.model ? (clampThinkingLevel(this.model, level) as ThinkingLevel) : "off";
  }

  // =========================================================================
  // Queue Mode Management
  // =========================================================================

  private syncQueueModesFromSettings(): void {
    this.agent.steeringMode = this.settingsManager.getSteeringMode();
    this.agent.followUpMode = this.settingsManager.getFollowUpMode();
  }

  /**
   * Set steering message mode.
   * Saves to settings.
   */
  setSteeringMode(mode: "all" | "one-at-a-time"): void {
    this.agent.steeringMode = mode;
    this.settingsManager.setSteeringMode(mode);
  }

  /**
   * Set follow-up message mode.
   * Saves to settings.
   */
  setFollowUpMode(mode: "all" | "one-at-a-time"): void {
    this.agent.followUpMode = mode;
    this.settingsManager.setFollowUpMode(mode);
  }

  // =========================================================================
  // Compaction
  // =========================================================================

  /**
   * Manually compact the session context.
   * Aborts current agent operation first.
   * @param customInstructions Optional instructions for the compaction summary
   */
  async compact(customInstructions?: string): Promise<CompactionResult> {
    this.disconnectFromAgent();
    await this.abort();
    this.compactionAbortController = new AbortController();
    this.emit({ type: "compaction_start", reason: "manual" });

    try {
      if (!this.model) {
        throw new Error(formatNoModelSelectedMessage());
      }

      const { apiKey, headers, env } = await this.getSummarizationRequestAuth(this.model);

      const pathEntries = this.sessionManager.getBranch();
      const settings = this.settingsManager.getCompactionSettings();

      const preparation = prepareCompaction(pathEntries, settings);
      if (!preparation) {
        // Check why we can't compact
        const lastEntry = pathEntries[pathEntries.length - 1];
        if (lastEntry?.type === "compaction") {
          throw new Error("Already compacted");
        }
        throw new Error("Nothing to compact (session too small)");
      }

      let extensionCompaction: CompactionResult | undefined;
      let fromExtension = false;

      if (this.extensionRunnerValue.hasHandlers("session_before_compact")) {
        const result = (await this.extensionRunnerValue.emit({
          type: "session_before_compact",
          preparation,
          branchEntries: pathEntries,
          ...(customInstructions === undefined ? {} : { customInstructions }),
          reason: "manual",
          willRetry: false,
          signal: this.compactionAbortController.signal,
        })) as SessionBeforeCompactResult | undefined;

        if (result?.cancel) {
          throw new Error("Compaction cancelled");
        }

        if (result?.compaction) {
          extensionCompaction = result.compaction;
          fromExtension = true;
        }
      }

      let summary: string;
      let firstKeptEntryId: string;
      let tokensBefore: number;
      let usage: Usage | undefined;
      let details: unknown;

      if (extensionCompaction) {
        // Extension provided compaction content
        summary = extensionCompaction.summary;
        firstKeptEntryId = extensionCompaction.firstKeptEntryId;
        tokensBefore = extensionCompaction.tokensBefore;
        usage = extensionCompaction.usage;
        details = extensionCompaction.details;
      } else {
        // Generate compaction result
        const result = await compact(
          preparation,
          this.model,
          apiKey,
          headers,
          customInstructions,
          this.compactionAbortController.signal,
          this.thinkingLevel,
          this.agent.streamFunction,
          env,
          this.settingsManager.getRetrySettings(),
          this.summarizationRetryCallbacks({ source: "compaction", reason: "manual" }),
        );
        summary = result.summary;
        firstKeptEntryId = result.firstKeptEntryId;
        tokensBefore = result.tokensBefore;
        usage = result.usage;
        details = result.details;
      }

      if (this.compactionAbortController.signal.aborted) {
        throw new Error("Compaction cancelled");
      }

      this.sessionManager.appendCompaction(
        summary,
        firstKeptEntryId,
        tokensBefore,
        details,
        fromExtension,
        usage,
      );
      const newEntries = this.sessionManager.getEntries();
      const sessionContext = this.sessionManager.buildSessionContext();
      this.agent.state.messages = sessionContext.messages;
      const estimatedTokensAfter = estimateMessagesTokens(sessionContext.messages);
      await this.appendCompactionSegments(preparation, this.compactionAbortController.signal);

      // Get the saved compaction entry for the extension event
      const savedCompactionEntry = newEntries.find(
        (e) => e.type === "compaction" && e.summary === summary,
      ) as CompactionEntry | undefined;

      if (this.extensionRunnerValue && savedCompactionEntry) {
        await this.extensionRunnerValue.emit({
          type: "session_compact",
          compactionEntry: savedCompactionEntry,
          fromExtension,
          reason: "manual",
          willRetry: false,
        });
      }

      const compactionResult: CompactionResult = {
        summary,
        firstKeptEntryId,
        tokensBefore,
        estimatedTokensAfter,
        ...(usage === undefined ? {} : { usage }),
        details,
      };
      this.emit({
        type: "compaction_end",
        reason: "manual",
        result: compactionResult,
        aborted: false,
        willRetry: false,
      });
      return compactionResult;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const aborted =
        message === "Compaction cancelled" ||
        (error instanceof Error && error.name === "AbortError");
      this.emit({
        type: "compaction_end",
        reason: "manual",
        result: undefined,
        aborted,
        willRetry: false,
        ...(aborted ? {} : { errorMessage: `Compaction failed: ${message}` }),
      });
      throw error;
    } finally {
      this.compactionAbortController = undefined;
      this.reconnectToAgent();
    }
  }

  /**
   * Cancel in-progress compaction (manual or auto).
   */
  abortCompaction(): void {
    this.compactionAbortController?.abort();
    this.autoCompactionAbortController?.abort();
  }

  /**
   * Cancel in-progress branch summarization.
   */
  abortBranchSummary(): void {
    this.branchSummaryAbortController?.abort();
  }

  /**
   * Check if compaction is needed and run it.
   * Called after agent_end and before prompt submission.
   *
   * Two cases:
   * 1. Overflow: LLM returned context overflow error, remove error message from agent state, compact, auto-retry
   * 2. Threshold: Context over threshold, compact, NO auto-retry (user continues manually)
   *
   * @param assistantMessage The assistant message to check
   * @param skipAbortedCheck If false, include aborted messages (for pre-prompt check). Default: true
   */
  private async checkCompaction(
    assistantMessage: AssistantMessage,
    skipAbortedCheck = true,
  ): Promise<boolean> {
    const settings = this.settingsManager.getCompactionSettings();
    if (!settings.enabled) return false;

    // Skip if message was aborted (user cancelled) - unless skipAbortedCheck is false
    if (skipAbortedCheck && assistantMessage.stopReason === "aborted") return false;

    const contextWindow = this.model?.contextWindow ?? 0;

    // Skip overflow check if the message came from a different model.
    // This handles the case where user switched from a smaller-context model (e.g. opus)
    // to a larger-context model (e.g. codex) - the overflow error from the old model
    // shouldn't trigger compaction for the new model.
    const sameModel =
      this.model &&
      assistantMessage.provider === this.model.provider &&
      assistantMessage.model === this.model.id;

    // Skip compaction checks if this assistant message is older than the latest
    // compaction boundary. This prevents a stale pre-compaction usage/error
    // from retriggering compaction on the first prompt after compaction.
    const compactionEntry = getLatestCompactionEntry(this.sessionManager.getBranch());
    const assistantIsFromBeforeCompaction =
      compactionEntry !== null &&
      assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
    if (assistantIsFromBeforeCompaction) {
      return false;
    }

    // Case 1: Overflow - LLM returned context overflow error, or reported usage exceeded
    // the configured window. A successful response over the configured window should compact
    // but must not retry: the assistant answer already completed and agent.continue() cannot
    // continue from an assistant message.
    if (sameModel && isContextOverflow(assistantMessage, contextWindow)) {
      const willRetry = assistantMessage.stopReason !== "stop";

      if (!willRetry) {
        return await this.runAutoCompaction("overflow", false);
      }

      if (this.overflowRecoveryAttempted) {
        this.emit({
          type: "compaction_end",
          reason: "overflow",
          result: undefined,
          aborted: false,
          willRetry: false,
          errorMessage:
            "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model.",
        });
        return false;
      }

      this.overflowRecoveryAttempted = true;
      // Remove the error message from agent state (it IS saved to session for history,
      // but we don't want it in context for the retry)
      const messages = this.agent.state.messages;
      const lastMessage = messages[messages.length - 1];
      if (lastMessage?.role === "assistant") {
        this.agent.state.messages = messages.slice(0, -1);
      }
      return await this.runAutoCompaction("overflow", willRetry);
    }

    // Case 2: Threshold - context is getting large
    // For error messages or all-zero usage messages, estimate from the last valid response.
    // This ensures sessions that hit persistent API errors (e.g. 529) or malformed zero-usage
    // responses can still compact and do not reset context accounting.
    let contextTokens: number;
    const directContextTokens = assistantMessage.usage
      ? calculateContextTokens(assistantMessage.usage)
      : 0;
    if (assistantMessage.stopReason === "error" || directContextTokens === 0) {
      const messages = this.agent.state.messages;
      const estimate = estimateContextTokens(messages);
      if (estimate.lastUsageIndex === null) return false; // No usage data at all
      // Verify the usage source is post-compaction. Kept pre-compaction messages
      // have stale usage reflecting the old (larger) context and would falsely
      // trigger compaction right after one just finished.
      const usageMsg = messages[estimate.lastUsageIndex];
      if (
        compactionEntry &&
        usageMsg?.role === "assistant" &&
        (usageMsg as AssistantMessage).timestamp <= new Date(compactionEntry.timestamp).getTime()
      ) {
        return false;
      }
      contextTokens = estimate.tokens;
    } else {
      contextTokens = directContextTokens;
    }
    // The cut point comes from the active profile and its per-model rules; the
    // reserve rule below is the fallback for a window we cannot size.
    const cut = readCompactionCut(this.cwd, getAgentDir(), this.settingsManager.isProjectTrusted());
    if (!cut.enabled) return false;
    const cutTokens = cut.cutTokens(contextWindow, this.model?.id ?? "");
    const reached =
      cutTokens === undefined
        ? shouldCompact(contextTokens, contextWindow, settings)
        : contextTokens >= cutTokens;
    if (reached) {
      return await this.runAutoCompaction("threshold", false);
    }
    return false;
  }

  /**
   * Internal: Run auto-compaction with events.
   */
  private async runAutoCompaction(
    reason: "overflow" | "threshold",
    willRetry: boolean,
  ): Promise<boolean> {
    const profileCut = readCompactionCut(
      this.cwd,
      getAgentDir(),
      this.settingsManager.isProjectTrusted(),
    );
    const settings = {
      ...this.settingsManager.getCompactionSettings(),
      ...(profileCut.protectedRecentTokens === undefined
        ? {}
        : { protectedRecentTokens: profileCut.protectedRecentTokens }),
    };
    let started = false;

    try {
      if (!this.model) {
        return false;
      }

      const promotion = await this.promoteForCompaction(reason);
      if (promotion) return willRetry;

      let apiKey: string | undefined;
      let headers: Record<string, string> | undefined;
      let env: Record<string, string> | undefined;
      if (this.agent.streamFunction === streamSimple) {
        ({ apiKey, headers, env } = await this.getRequiredRequestAuth(this.model));
      } else {
        ({ apiKey, headers, env } = await this.getSummarizationRequestAuth(this.model));
      }

      const pathEntries = this.sessionManager.getBranch();

      const preparation = prepareCompaction(pathEntries, settings);
      if (!preparation) {
        return false;
      }

      this.emit({ type: "compaction_start", reason });
      this.autoCompactionAbortController = new AbortController();
      started = true;

      let extensionCompaction: CompactionResult | undefined;
      let fromExtension = false;

      if (this.extensionRunnerValue.hasHandlers("session_before_compact")) {
        const extensionResult = (await this.extensionRunnerValue.emit({
          type: "session_before_compact",
          preparation,
          branchEntries: pathEntries,
          reason,
          willRetry,
          signal: this.autoCompactionAbortController.signal,
        })) as SessionBeforeCompactResult | undefined;

        if (extensionResult?.cancel) {
          this.emit({
            type: "compaction_end",
            reason,
            result: undefined,
            aborted: true,
            willRetry: false,
          });
          return false;
        }

        if (extensionResult?.compaction) {
          extensionCompaction = extensionResult.compaction;
          fromExtension = true;
        }
      }

      let summary: string;
      let firstKeptEntryId: string;
      let tokensBefore: number;
      let usage: Usage | undefined;
      let details: unknown;

      if (extensionCompaction) {
        // Extension provided compaction content
        summary = extensionCompaction.summary;
        firstKeptEntryId = extensionCompaction.firstKeptEntryId;
        tokensBefore = extensionCompaction.tokensBefore;
        usage = extensionCompaction.usage;
        details = extensionCompaction.details;
      } else {
        // Generate compaction result
        const compactResult = await compact(
          preparation,
          this.model,
          apiKey,
          headers,
          undefined,
          this.autoCompactionAbortController.signal,
          this.thinkingLevel,
          this.agent.streamFunction,
          env,
          this.settingsManager.getRetrySettings(),
          this.summarizationRetryCallbacks({ source: "compaction", reason }),
        );
        summary = compactResult.summary;
        firstKeptEntryId = compactResult.firstKeptEntryId;
        tokensBefore = compactResult.tokensBefore;
        usage = compactResult.usage;
        details = compactResult.details;
      }

      if (this.autoCompactionAbortController.signal.aborted) {
        this.emit({
          type: "compaction_end",
          reason,
          result: undefined,
          aborted: true,
          willRetry: false,
        });
        return false;
      }

      this.sessionManager.appendCompaction(
        summary,
        firstKeptEntryId,
        tokensBefore,
        details,
        fromExtension,
        usage,
      );
      const newEntries = this.sessionManager.getEntries();
      const sessionContext = this.sessionManager.buildSessionContext();
      this.agent.state.messages = sessionContext.messages;
      const estimatedTokensAfter = estimateMessagesTokens(sessionContext.messages);
      await this.appendCompactionSegments(preparation, this.autoCompactionAbortController.signal);

      // Get the saved compaction entry for the extension event
      const savedCompactionEntry = newEntries.find(
        (e) => e.type === "compaction" && e.summary === summary,
      ) as CompactionEntry | undefined;

      if (this.extensionRunnerValue && savedCompactionEntry) {
        await this.extensionRunnerValue.emit({
          type: "session_compact",
          compactionEntry: savedCompactionEntry,
          fromExtension,
          reason,
          willRetry,
        });
      }

      const result: CompactionResult = {
        summary,
        firstKeptEntryId,
        tokensBefore,
        estimatedTokensAfter,
        ...(usage === undefined ? {} : { usage }),
        details,
      };
      this.emit({ type: "compaction_end", reason, result, aborted: false, willRetry });

      if (willRetry) {
        const messages = this.agent.state.messages;
        const lastMsg = messages[messages.length - 1];
        if (lastMsg?.role === "assistant" && (lastMsg as AssistantMessage).stopReason === "error") {
          this.agent.state.messages = messages.slice(0, -1);
        }
        return true;
      }

      // Auto-compaction can complete while follow-up/steering/custom messages are waiting.
      // Continue once so queued messages are delivered.
      return this.agent.hasQueuedMessages();
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "compaction failed";
      if (started) {
        this.emit({
          type: "compaction_end",
          reason,
          result: undefined,
          aborted: false,
          willRetry: false,
          errorMessage:
            reason === "overflow"
              ? `Context overflow recovery failed: ${errorMessage}`
              : `Auto-compaction failed: ${errorMessage}`,
        });
      }
      return false;
    } finally {
      this.autoCompactionAbortController = undefined;
    }
  }

  /** Persist opt-in recovery segments only after compaction crosses its boundary. */
  private async appendCompactionSegments(
    preparation: {
      readonly messagesToSummarize: readonly {
        readonly role?: unknown;
        readonly content?: unknown;
      }[];
    },
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return;
    const profile = readProfileBlock(
      {
        cwd: this.cwd,
        agentDir: this.agentDir,
        projectTrusted: this.settingsManager.isProjectTrusted(),
      },
      "compaction",
    );
    if (profile?.["segments"] !== true) return;
    const result = writeCompactionSegments(
      this.agentDir,
      compactionSessionId(this.sessionManager.getSessionFile()),
      preparation.messagesToSummarize.map((message) => ({
        role: typeof message.role === "string" ? message.role : "message",
        content: message.content,
      })),
    );
    if (signal.aborted || result.pointerText === "") return;
    await this.sendCustomMessage({
      customType: COMPACTION_SEGMENTS_TYPE,
      content: result.pointerText,
      display: false,
      details: undefined,
    });
  }

  /** Switch to the smallest authenticated model with a strictly larger context window. */
  private async promoteForCompaction(reason: "overflow" | "threshold"): Promise<boolean> {
    const current = this.model;
    if (!current) return false;
    const cut = readCompactionCut(this.cwd, getAgentDir(), this.settingsManager.isProjectTrusted());
    if (!cut.promote) return false;
    const candidates = (await this.modelRuntimeValue.getAvailable()).filter(
      (model) => (model.contextWindow ?? 0) > (current.contextWindow ?? 0),
    );
    candidates.sort(
      (left, right) =>
        (left.contextWindow ?? 0) - (right.contextWindow ?? 0) ||
        left.provider.localeCompare(right.provider) ||
        left.id.localeCompare(right.id),
    );
    for (const model of candidates) {
      if (!(await this.modelRuntimeValue.checkAuth(model.provider))) continue;
      await this.setModel(model);
      this.emit({ type: "compaction_promotion", reason, previousModel: current, model });
      return true;
    }
    return false;
  }

  /**
   * Toggle auto-compaction setting.
   */
  setAutoCompactionEnabled(enabled: boolean): void {
    this.settingsManager.setCompactionEnabled(enabled);
  }

  /** Whether auto-compaction is enabled */
  get autoCompactionEnabled(): boolean {
    return this.settingsManager.getCompactionEnabled();
  }

  async bindExtensions(bindings: ExtensionBindings): Promise<void> {
    if (bindings.uiContext !== undefined) {
      this.extensionUIContext = bindings.uiContext;
    }
    if (bindings.mode !== undefined) {
      this.extensionMode = bindings.mode;
    }
    if (bindings.commandContextActions !== undefined) {
      this.extensionCommandContextActions = bindings.commandContextActions;
    }
    if (bindings.abortHandler !== undefined) {
      this.extensionAbortHandler = bindings.abortHandler;
    }
    if (bindings.shutdownHandler !== undefined) {
      this.extensionShutdownHandler = bindings.shutdownHandler;
    }
    if (bindings.onError !== undefined) {
      this.extensionErrorListener = bindings.onError;
    }

    this.applyExtensionBindings(this.extensionRunnerValue);
    this.initializeCompactionRules();
    // Before the handlers run, so a session never inherits the previous one's recorded
    // rejections or a bypass someone left on.
    this.extensionRunnerValue.resetAuthoritySession();
    this.runOptionalExtensionLifecycle();
    await this.surfaceAuthNote();
    await this.extensionRunnerValue.emit(this.sessionStartEvent);
    await this.runSessionDigest();
    await this.extendResourcesFromExtensions(
      this.sessionStartEvent.reason === "reload" ? "reload" : "startup",
    );
  }

  private initializeCompactionRules(): void {
    seedCompactionRules(this.agentDir);
    if (readCompactionRules(this.agentDir).invalid) {
      this.extensionUIContext?.notify(
        "sypi-compaction: compaction.json is malformed — using no per-model rules",
        "warning",
      );
    }
  }

  private async runSessionDigest(): Promise<void> {
    const context = this.extensionRunnerValue.createContext();
    await runSessionDigest({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
      notify: (message) => context.ui.notify(message, "info"),
    });
  }

  private runOptionalExtensionLifecycle(): void {
    runOptionalExtensionLifecycle({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
      disabledExtensionPaths: this.resourceLoaderValue.getDisabledExtensionPaths?.() ?? [],
      ...(this.extensionUIContext?.notify === undefined
        ? {}
        : { notify: this.extensionUIContext.notify }),
    });
  }

  private async surfaceAuthNote(): Promise<void> {
    const report = readAuthNote(this.agentDir);
    const note = formatAuthNote(report);
    if (note !== undefined) {
      await this.sendCustomMessage({
        customType: "sypi-authnote",
        content: note,
        display: false,
        details: undefined,
      });
    }
    const banner = formatAuthExpiryBanner(report);
    if (banner !== undefined && this.extensionUIContext !== undefined) {
      this.extensionUIContext.notify(banner, "warning");
    }
  }

  private async extendResourcesFromExtensions(reason: "startup" | "reload"): Promise<void> {
    if (!this.extensionRunnerValue.hasHandlers("resources_discover")) {
      return;
    }

    const { skillPaths, promptPaths, themePaths } =
      await this.extensionRunnerValue.emitResourcesDiscover(this.cwd, reason);

    if (skillPaths.length === 0 && promptPaths.length === 0 && themePaths.length === 0) {
      return;
    }

    const extensionPaths: ResourceExtensionPaths = {
      skillPaths: this.buildExtensionResourcePaths(skillPaths),
      promptPaths: this.buildExtensionResourcePaths(promptPaths),
      themePaths: this.buildExtensionResourcePaths(themePaths),
    };

    this.resourceLoaderValue.extendResources(extensionPaths);
    this.baseSystemPrompt = this.rebuildSystemPrompt(this.getActiveToolNames());
    this.agent.state.systemPrompt = this.baseSystemPrompt;
  }

  private buildExtensionResourcePaths(
    entries: Array<{ path: string; extensionPath: string }>,
  ): Array<{
    path: string;
    metadata: { source: string; scope: "temporary"; origin: "top-level"; baseDir?: string };
  }> {
    return entries.map((entry) => {
      const source = this.getExtensionSourceLabel(entry.extensionPath);
      const baseDir = entry.extensionPath.startsWith("<")
        ? undefined
        : dirname(entry.extensionPath);
      return {
        path: entry.path,
        metadata: {
          source,
          scope: "temporary",
          origin: "top-level",
          ...(baseDir === undefined ? {} : { baseDir }),
        },
      };
    });
  }

  private getExtensionSourceLabel(extensionPath: string): string {
    if (extensionPath.startsWith("<")) {
      return `extension:${extensionPath.replace(/[<>]/g, "")}`;
    }
    const base = basename(extensionPath);
    const name = base.replace(/\.(ts|js)$/, "");
    return `extension:${name}`;
  }

  private applyExtensionBindings(runner: ExtensionRunner): void {
    runner.setUIContext(this.extensionUIContext, this.extensionMode);
    runner.bindCommandContext(this.extensionCommandContextActions);

    this.extensionErrorUnsubscriber?.();
    this.extensionErrorUnsubscriber = this.extensionErrorListener
      ? runner.onError(this.extensionErrorListener)
      : undefined;
  }

  private refreshCurrentModelFromRegistry(): void {
    const currentModel = this.model;
    if (!currentModel) {
      return;
    }

    const refreshedModel = this.modelRuntimeValue.getModel(currentModel.provider, currentModel.id);
    if (!refreshedModel || refreshedModel === currentModel) {
      return;
    }

    this.agent.state.model = refreshedModel;
  }

  private bindExtensionCore(runner: ExtensionRunner): void {
    const providerAuth =
      this.providerAuth ??
      createInteractiveModelProviderAuthHost(this.modelRuntimeValue, {
        select: (title, options, dialogOptions) =>
          runner.getUIContext().select(title, options, dialogOptions),
        input: (title, placeholder, dialogOptions) =>
          runner.getUIContext().input(title, placeholder, dialogOptions),
        notify: (message, type) => runner.getUIContext().notify(message, type),
      });
    const getCommands = (): SlashCommandInfo[] => {
      const extensionCommands: SlashCommandInfo[] = runner
        .getRegisteredCommands()
        .map((command) => ({
          name: command.invocationName,
          ...(command.description === undefined ? {} : { description: command.description }),
          source: "extension",
          sourceInfo: command.sourceInfo,
        }));

      const templates: SlashCommandInfo[] = this.promptTemplates.map((template) => ({
        name: template.name,
        description: template.description,
        source: "prompt",
        sourceInfo: template.sourceInfo,
      }));

      const skills: SlashCommandInfo[] = this.resourceLoaderValue
        .getSkills()
        .skills.map((skill) => ({
          name: `skill:${skill.name}`,
          description: skill.description,
          source: "skill",
          sourceInfo: skill.sourceInfo,
        }));

      return [...extensionCommands, ...templates, ...skills];
    };

    runner.bindCore(
      {
        sendMessage: (message, options) => {
          this.sendCustomMessage(message, options).catch((err) => {
            runner.emitError({
              extensionPath: "<runtime>",
              event: "send_message",
              error: err instanceof Error ? err.message : String(err),
            });
          });
        },
        sendUserMessage: (content, options) => {
          this.sendUserMessage(content, options).catch((err) => {
            runner.emitError({
              extensionPath: "<runtime>",
              event: "send_user_message",
              error: err instanceof Error ? err.message : String(err),
            });
          });
        },
        appendEntry: (customType, data) => {
          const entryId = this.sessionManager.appendCustomEntry(customType, data);
          const entry = this.sessionManager.getEntry(entryId);
          if (entry) {
            this.emit({ type: "entry_appended", entry });
          }
        },
        setSessionName: (name) => {
          this.setSessionName(name);
        },
        getSessionName: () => {
          return this.sessionManager.getSessionName();
        },
        setLabel: (entryId, label) => {
          this.sessionManager.appendLabelChange(entryId, label);
        },
        getActiveTools: () => this.getActiveToolNames(),
        getAllTools: () => this.getAllTools(),
        setActiveTools: (toolNames) => this.setActiveToolsByName(toolNames),
        refreshTools: () => this.refreshToolRegistry(),
        getCommands,
        setModel: async (model) => {
          if (!this.modelRuntimeValue.hasConfiguredAuth(model.provider)) return false;
          await this.setModel(model);
          return true;
        },
        getThinkingLevel: () => this.thinkingLevel,
        setThinkingLevel: (level) => this.setPreferredThinkingLevel(level),
      },
      {
        getModel: () => this.model,
        isIdle: () => this.isIdle,
        isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
        getSignal: () => this.agent.signal,
        abort: () => {
          if (this.extensionAbortHandler) {
            this.extensionAbortHandler();
            return;
          }
          void this.abort();
        },
        hasPendingMessages: () => this.pendingMessageCount > 0,
        rewindConversation: async (targetId) => {
          if (this.sessionManager.getEntry(targetId) === undefined) {
            throw new Error(`Entry ${targetId} not found`);
          }
          this.pendingConversationRewind = targetId;
          this.agent.abort();
          return { cancelled: false };
        },
        shutdown: () => {
          this.extensionShutdownHandler?.();
        },
        getContextUsage: () => this.getContextUsage(),
        compact: (options) => {
          void (async () => {
            try {
              const result = await this.compact(options?.customInstructions);
              options?.onComplete?.(result);
            } catch (error) {
              const err = error instanceof Error ? error : new Error(String(error));
              options?.onError?.(err);
            }
          })();
        },
        getSystemPrompt: () => this.systemPrompt,
        getContextRuntimeSnapshot: () => this.getContextRuntimeSnapshot(),
        getSystemPromptOptions: () => this.baseSystemPromptOptions,
        providerAuth,
        oauth: createExtensionOAuthHost(),
        cheapQuery: this.cheapQueryHost,
      },
      {
        registerProvider: (name, config) => {
          this.modelRuntimeValue.registerProvider(name, config);
          this.extensionProviderIds.add(name);
          this.refreshCurrentModelFromRegistry();
        },
        registerNativeProvider: (provider) => {
          this.modelRuntimeValue.registerNativeProvider(provider);
          this.extensionProviderIds.add(provider.id);
          this.refreshCurrentModelFromRegistry();
        },
        unregisterProvider: (name) => {
          this.modelRuntimeValue.unregisterProvider(name);
          this.extensionProviderIds.delete(name);
          this.refreshCurrentModelFromRegistry();
        },
      },
    );
  }

  private refreshToolRegistry(options?: {
    activeToolNames?: string[];
    includeAllExtensionTools?: boolean;
  }): void {
    const previousRegistryNames = new Set(this.toolRegistry.keys());
    const previousActiveToolNames = this.getActiveToolNames();
    const allowedToolNames = this.allowedToolNames;
    const excludedToolNames = this.excludedToolNames;
    const isAllowedTool = (name: string): boolean =>
      (!allowedToolNames || allowedToolNames.has(name)) && !excludedToolNames?.has(name);
    const isPackageOwnedTool = (name: string): boolean =>
      name === "edit" ||
      (name === "agent" && this.subagentToolAdapter !== undefined) ||
      (name === "ask_user" && this.askUserToolAdapter !== undefined);

    const registeredTools = this.extensionRunnerValue.getAllRegisteredTools();
    const allCustomTools = [
      ...registeredTools,
      ...this.customTools.map((definition) => ({
        definition,
        sourceInfo: createSyntheticSourceInfo(`<sdk:${definition.name}>`, { source: "sdk" }),
      })),
    ].filter(
      (tool) => isAllowedTool(tool.definition.name) && !isPackageOwnedTool(tool.definition.name),
    );
    const definitionRegistry = new Map<string, ToolDefinitionEntry>(
      Array.from(this.baseToolDefinitions.entries())
        .filter(([name]) => isAllowedTool(name))
        .map(([name, definition]) => [
          name,
          {
            definition,
            sourceInfo: createSyntheticSourceInfo(`<builtin:${name}>`, { source: "builtin" }),
          },
        ]),
    );
    for (const tool of allCustomTools) {
      definitionRegistry.set(tool.definition.name, {
        definition: tool.definition,
        sourceInfo: tool.sourceInfo,
      });
    }
    this.toolDefinitions = definitionRegistry;
    this.toolPromptSnippets = new Map(
      Array.from(definitionRegistry.values())
        .map(({ definition }) => {
          const snippet = this.normalizePromptSnippet(definition.promptSnippet);
          return snippet ? ([definition.name, snippet] as const) : undefined;
        })
        .filter((entry): entry is readonly [string, string] => entry !== undefined),
    );
    this.toolPromptGuidelines = new Map(
      Array.from(definitionRegistry.values())
        .map(({ definition }) => {
          const guidelines = this.normalizePromptGuidelines(definition.promptGuidelines);
          return guidelines.length > 0 ? ([definition.name, guidelines] as const) : undefined;
        })
        .filter((entry): entry is readonly [string, string[]] => entry !== undefined),
    );
    const runner = this.extensionRunnerValue;
    const wrappedExtensionTools = wrapRegisteredTools(allCustomTools, runner);
    const wrappedBuiltInTools = wrapRegisteredTools(
      Array.from(this.baseToolDefinitions.values())
        .filter((definition) => isAllowedTool(definition.name))
        .map((definition) => ({
          definition,
          sourceInfo: createSyntheticSourceInfo(`<builtin:${definition.name}>`, {
            source: "builtin",
          }),
        })),
      runner,
    );

    const toolRegistry = new Map(wrappedBuiltInTools.map((tool) => [tool.name, tool]));
    for (const tool of wrappedExtensionTools as AgentTool[]) {
      toolRegistry.set(tool.name, tool);
    }
    this.toolRegistry = toolRegistry;

    const nextActiveToolNames = (
      options?.activeToolNames ? [...options.activeToolNames] : [...previousActiveToolNames]
    ).filter((name) => isAllowedTool(name));

    if (allowedToolNames) {
      for (const toolName of this.toolRegistry.keys()) {
        if (allowedToolNames.has(toolName)) {
          nextActiveToolNames.push(toolName);
        }
      }
    } else if (options?.includeAllExtensionTools) {
      for (const tool of wrappedExtensionTools) {
        nextActiveToolNames.push(tool.name);
      }
    } else if (!options?.activeToolNames) {
      for (const toolName of this.toolRegistry.keys()) {
        if (!previousRegistryNames.has(toolName)) {
          nextActiveToolNames.push(toolName);
        }
      }
    }

    this.replaceActiveToolsByName([...new Set(nextActiveToolNames)]);
  }

  private buildRuntime(options: {
    activeToolNames?: string[];
    flagValues?: Map<string, boolean | string>;
    includeAllExtensionTools?: boolean;
  }): void {
    const autoResizeImages = this.settingsManager.getImageAutoResize();
    const shellCommandPrefix = this.settingsManager.getShellCommandPrefix();
    const shellPath = this.settingsManager.getShellPath();
    const profileOptions = {
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    };
    const structuralSummaryThreshold = readStructuralSummaryThreshold(profileOptions);
    const virtualResolver = createToolResultVirtualReadResolver(profileOptions);
    const baseToolDefinitions = this.baseToolsOverride
      ? Object.fromEntries(
          Object.entries(this.baseToolsOverride).map(([name, tool]) => [
            name,
            createToolDefinitionFromAgentTool(tool),
          ]),
        )
      : createAllToolDefinitions(this.cwd, {
          read: {
            autoResizeImages,
            ...(structuralSummaryThreshold === undefined ? {} : { structuralSummaryThreshold }),
            ...(virtualResolver === undefined ? {} : { virtualResolver }),
          },
          bash: {
            ...(shellCommandPrefix === undefined ? {} : { commandPrefix: shellCommandPrefix }),
            ...(shellPath === undefined ? {} : { shellPath }),
            timeoutPolicy: readBashTimeoutProfile(profileOptions),
          },
          edit: { projectWrite: { authority: this.projectWriteAuthority } },
        });
    this.baseToolDefinitions = new Map(
      Object.entries(baseToolDefinitions).map(([name, tool]) => [name, tool as ToolDefinition]),
    );
    if (this.subagentToolAdapter !== undefined) {
      this.baseToolDefinitions.set(
        "agent",
        createSubagentToolDefinition(this.subagentToolAdapter) as ToolDefinition,
      );
    }
    if (this.askUserToolAdapter !== undefined) {
      this.baseToolDefinitions.set(
        "ask_user",
        createAskUserToolDefinition(this.askUserToolAdapter) as ToolDefinition,
      );
    }

    const extensionsResult = this.resourceLoaderValue.getExtensions();
    if (options.flagValues) {
      for (const [name, value] of options.flagValues) {
        extensionsResult.runtime.flagValues.set(name, value);
      }
    }

    const nextExtensionRunner = new ExtensionRunner(
      extensionsResult.extensions,
      extensionsResult.runtime,
      this.cwd,
      this.sessionManager,
      new ModelRegistry(this.modelRuntimeValue),
      this.agentDir,
    );
    nextExtensionRunner.bindContextAppendAdmission(this.contextAppendAdmission);
    installLoopGuard(extensionsResult.runtime.toolAuthority, {
      agentDir: this.agentDir,
      getSessionEntries: () => this.sessionManager.getEntries(),
      isUsingOAuth: (provider) => this.modelRuntimeValue.isUsingOAuth(provider),
    });
    extensionsResult.runtime.toolAuthority.bindPermissionApprovalHost(this.permissionApprovalHost);
    extensionsResult.runtime.toolAuthority.bindPermissionAuthorityService(
      this.permissionAuthorityService,
    );
    const previousExtensionRunner = this.extensionRunnerValue;
    previousExtensionRunner?.invalidate();
    this.extensionRunnerValue = nextExtensionRunner;
    if (this.extensionRunnerRef) {
      this.extensionRunnerRef.current = this.extensionRunnerValue;
    }
    this.bindExtensionCore(this.extensionRunnerValue);
    this.applyExtensionBindings(this.extensionRunnerValue);

    const defaultActiveToolNames = this.baseToolsOverride
      ? Object.keys(this.baseToolsOverride)
      : ["read", "bash", "edit", "write"];
    if (this.subagentToolAdapter !== undefined) defaultActiveToolNames.push("agent");
    if (this.askUserToolAdapter !== undefined) defaultActiveToolNames.push("ask_user");
    const baseActiveToolNames = options.activeToolNames ?? defaultActiveToolNames;
    this.refreshToolRegistry({
      activeToolNames: baseActiveToolNames,
      ...(options.includeAllExtensionTools === undefined
        ? {}
        : { includeAllExtensionTools: options.includeAllExtensionTools }),
    });
  }

  async reload(options?: { beforeSessionStart?: () => void | Promise<void> }): Promise<void> {
    const previousFlagValues = this.extensionRunnerValue.getFlagValues();
    await emitSessionShutdownEvent(this.extensionRunnerValue, {
      type: "session_shutdown",
      reason: "reload",
    });
    await this.settingsManager.reload();
    this.syncQueueModesFromSettings();
    // Reload deliberately does not call resetApiProviders(): the compat
    // registry reset wipes every non-builtin provider, including the current
    // session's own (custom/OAuth/faux). The next prompt then fails with a
    // missing-provider error that the retry classifier can misfire on (a bare
    // status-code substring in an arbitrary error id), emitting spurious
    // turn_starts. Builtin provider instances are stateless wrappers that read
    // auth from options at call time, so reload gains nothing from the wipe.
    await this.resourceLoaderValue.reload();
    // Quarantine is session-scoped policy, never reload-scoped extension state.
    // Reset before binding the replacement authority so no taint survives reload.
    this.permissionAuthorityService?.resetSession();
    const previousExtensionProviderIds = new Set(this.extensionProviderIds);
    this.extensionProviderIds.clear();
    this.buildRuntime({
      activeToolNames: this.getActiveToolNames(),
      flagValues: previousFlagValues,
      includeAllExtensionTools: true,
    });
    // A provider whose extension did not come back after the reload would stay
    // selectable while holding closures from the invalidated runner.
    let orphanRemoved = false;
    for (const providerId of previousExtensionProviderIds) {
      if (this.extensionProviderIds.has(providerId)) continue;
      this.modelRuntimeValue.unregisterProvider(providerId);
      orphanRemoved = true;
    }
    if (orphanRemoved) this.refreshCurrentModelFromRegistry();

    const hasBindings =
      this.extensionUIContext ||
      this.extensionCommandContextActions ||
      this.extensionShutdownHandler ||
      this.extensionErrorListener;
    if (hasBindings) {
      await options?.beforeSessionStart?.();
      this.runOptionalExtensionLifecycle();
      await this.extensionRunnerValue.emit({ type: "session_start", reason: "reload" });
      await this.runSessionDigest();
      await this.extendResourcesFromExtensions("reload");
    }
  }

  // =========================================================================
  // Auto-Retry
  // =========================================================================

  /**
   * Check if an error is retryable (overloaded, rate limit, server errors).
   * Context overflow errors are NOT retryable (handled by compaction instead).
   */
  private isRetryableError(message: AssistantMessage): boolean {
    // Context overflow is handled by compaction, not retry.
    if (isContextOverflow(message, this.model?.contextWindow ?? 0)) return false;
    return isRetryableAssistantError(message);
  }

  /**
   * Retry policy + callbacks shared by compaction and branch-summary summarization calls.
   * Uses the same `settings.retry` budget/backoff as agent-turn retries so a single transient
   * stream drop no longer fails the whole operation. `source` carries the context
   * the TUI needs to render the retry and recreate the underlying indicator.
   */
  private summarizationRetryCallbacks(
    source:
      | { source: "branchSummary" }
      | { source: "compaction"; reason: "manual" | "threshold" | "overflow" },
  ): RetryCallbacks {
    return {
      onRetryScheduled: (attempt, maxAttempts, delayMs, errorMessage) => {
        this.emit({
          type: "summarization_retry_scheduled",
          attempt,
          maxAttempts,
          delayMs,
          errorMessage,
        });
      },
      onRetryAttemptStart: () => {
        this.emit({
          type: "summarization_retry_attempt_start",
          ...source,
        });
      },
      onRetryFinished: () => {
        this.emit({ type: "summarization_retry_finished" });
      },
    };
  }

  /**
   * Prepare a retryable error for continuation with exponential backoff.
   * @returns true if the caller should continue the agent, false otherwise
   */
  private async prepareRetry(message: AssistantMessage): Promise<boolean> {
    const settings = this.settingsManager.getRetrySettings();
    if (!settings.enabled) {
      return false;
    }

    this.retryAttemptValue++;

    if (this.retryAttemptValue > settings.maxRetries) {
      // Preserve the completed attempt count so post-run handling can emit the final failure.
      this.retryAttemptValue--;
      return false;
    }

    const delayMs = settings.baseDelayMs * 2 ** (this.retryAttemptValue - 1);

    this.emit({
      type: "auto_retry_start",
      attempt: this.retryAttemptValue,
      maxAttempts: settings.maxRetries,
      delayMs,
      errorMessage: message.errorMessage || "Unknown error",
    });
    this.sessionManager.appendRetry(
      message.provider,
      message.model,
      this.retryAttemptValue,
      "scheduled",
    );

    // Remove error message from agent state (keep in session for history)
    const messages = this.agent.state.messages;
    const lastMessage = messages[messages.length - 1];
    if (lastMessage?.role === "assistant") {
      this.agent.state.messages = messages.slice(0, -1);
    }

    // Wait with exponential backoff (abortable)
    this.retryAbortController = new AbortController();
    try {
      await sleep(delayMs, this.retryAbortController.signal);
    } catch {
      // Aborted during sleep - emit end event so UI can clean up
      const attempt = this.retryAttemptValue;
      this.retryAttemptValue = 0;
      this.sessionManager.appendRetry(message.provider, message.model, attempt, "cancelled");
      this.emit({
        type: "auto_retry_end",
        success: false,
        attempt,
        finalError: "Retry cancelled",
      });
      return false;
    } finally {
      this.retryAbortController = undefined;
    }

    return true;
  }

  /**
   * Cancel in-progress retry.
   */
  abortRetry(): void {
    this.retryAbortController?.abort();
  }

  /** Whether auto-retry is currently in progress */
  get isRetrying(): boolean {
    return this.retryAbortController !== undefined;
  }

  /** Whether auto-retry is enabled */
  get autoRetryEnabled(): boolean {
    return this.settingsManager.getRetryEnabled();
  }

  /**
   * Toggle auto-retry setting.
   */
  setAutoRetryEnabled(enabled: boolean): void {
    this.settingsManager.setRetryEnabled(enabled);
  }

  // =========================================================================
  // Bash Execution
  // =========================================================================

  /**
   * Execute a bash command.
   * Adds result to agent context and session.
   * @param command The bash command to execute
   * @param onChunk Optional streaming callback for output
   * @param options.excludeFromContext If true, command output won't be sent to LLM (!! prefix)
   * @param options.id Optional identifier included in bash execution update events
   * @param options.operations Custom BashOperations for remote execution
   */
  async executeBash(
    command: string,
    onChunk?: (chunk: string) => void,
    options?: { excludeFromContext?: boolean; id?: string; operations?: BashOperations },
  ): Promise<BashResult> {
    const abortController = new AbortController();
    this.bashAbortControllers.add(abortController);

    // Apply command prefix if configured (e.g., "shopt -s expand_aliases" for alias support)
    const prefix = this.settingsManager.getShellCommandPrefix();
    const shellPath = this.settingsManager.getShellPath();
    const resolvedCommand = prefix ? `${prefix}\n${command}` : command;

    try {
      const minimizeOutput = readBashOutputMinimizerEnabled({
        cwd: this.cwd,
        agentDir: getAgentDir(),
        projectTrusted: this.settingsManager.isProjectTrusted(),
      });
      const rawOutputDirectory = this.sessionManager.isPersisted()
        ? this.sessionManager.getSessionDir()
        : undefined;
      const result = await executeBashWithOperations(
        resolvedCommand,
        this.sessionManager.getCwd(),
        options?.operations ?? createLocalBashOperations({ shellPath }),
        {
          onChunk: (delta) => {
            onChunk?.(delta);
            this.emit({
              type: "bash_execution_update",
              delta,
              ...(options?.id === undefined ? {} : { id: options.id }),
            });
          },
          signal: abortController.signal,
          ...(minimizeOutput ? { minimizeOutput: true } : {}),
          ...(rawOutputDirectory !== undefined ? { rawOutputDirectory } : {}),
        },
      );

      this.recordBashResult(command, result, options);
      return result;
    } finally {
      this.bashAbortControllers.delete(abortController);
    }
  }

  /**
   * Record a bash execution result in session history.
   * Used by executeBash and by extensions that handle bash execution themselves.
   */
  recordBashResult(
    command: string,
    result: BashResult,
    options?: { excludeFromContext?: boolean },
  ): void {
    const bashMessage: BashExecutionMessage = {
      role: "bashExecution",
      command,
      output: result.output,
      exitCode: result.exitCode,
      cancelled: result.cancelled,
      truncated: result.truncated,
      ...(result.fullOutputPath === undefined ? {} : { fullOutputPath: result.fullOutputPath }),
      timestamp: Date.now(),
      ...(options?.excludeFromContext === undefined
        ? {}
        : { excludeFromContext: options.excludeFromContext }),
    };

    // If agent is streaming, defer adding to avoid breaking tool_use/tool_result ordering
    if (this.isStreaming) {
      // Queue for later - will be flushed on agent_end
      this.pendingBashMessages.push(bashMessage);
    } else {
      // Add to agent state immediately
      this.agent.state.messages.push(bashMessage);

      // Save to session
      this.sessionManager.appendMessage(bashMessage);
    }
  }

  /**
   * Cancel running bash command.
   */
  abortBash(): void {
    for (const abortController of this.bashAbortControllers) {
      abortController.abort();
    }
  }

  /** Whether a bash command is currently running */
  get isBashRunning(): boolean {
    return this.bashAbortControllers.size > 0;
  }

  /** Whether there are pending bash messages waiting to be flushed */
  get hasPendingBashMessages(): boolean {
    return this.pendingBashMessages.length > 0;
  }

  /**
   * Flush pending bash messages to agent state and session.
   * Called after agent turn completes to maintain proper message ordering.
   */
  private flushPendingBashMessages(): void {
    if (this.pendingBashMessages.length === 0) return;

    for (const bashMessage of this.pendingBashMessages) {
      // Add to agent state
      this.agent.state.messages.push(bashMessage);

      // Save to session
      this.sessionManager.appendMessage(bashMessage);
    }

    this.pendingBashMessages = [];
  }

  // =========================================================================
  // Session Management
  // =========================================================================

  /**
   * Set a display name for the current session.
   */
  setSessionName(name: string): void {
    this.sessionManager.appendSessionInfo(name);
    const event = {
      type: "session_info_changed",
      name: this.sessionManager.getSessionName(),
    } as const;
    this.emit(event);
    void this.extensionRunnerValue.emit(event);
  }

  // =========================================================================
  // Tree Navigation
  // =========================================================================

  /**
   * Navigate to a different node in the session tree.
   * Unlike fork() which creates a new session file, this stays in the same file.
   *
   * @param targetId The entry ID to navigate to
   * @param options.summarize Whether user wants to summarize abandoned branch
   * @param options.customInstructions Custom instructions for summarizer
   * @param options.replaceInstructions If true, customInstructions replaces the default prompt
   * @param options.label Label to attach to the branch summary entry
   * @returns Result with editorText (if user message) and cancelled status
   */
  async navigateTree(
    targetId: string,
    options: {
      summarize?: boolean;
      customInstructions?: string;
      replaceInstructions?: boolean;
      label?: string;
    } = {},
    allowActive = false,
  ): Promise<{
    editorText?: string;
    cancelled: boolean;
    aborted?: boolean;
    summaryEntry?: BranchSummaryEntry;
  }> {
    if (this.isStreaming && !allowActive) {
      throw new Error(
        "Wait for the current response to finish before navigating the session tree.",
      );
    }

    const oldLeafId = this.sessionManager.getLeafId();

    // No-op if already at target
    if (targetId === oldLeafId) {
      return { cancelled: false };
    }

    // Model required for summarization
    if (options.summarize && !this.model) {
      throw new Error("No model available for summarization");
    }

    const targetEntry = this.sessionManager.getEntry(targetId);
    if (!targetEntry) {
      throw new Error(`Entry ${targetId} not found`);
    }

    // Collect entries to summarize (from old leaf to common ancestor)
    const { entries: entriesToSummarize, commonAncestorId } = collectEntriesForBranchSummary(
      this.sessionManager,
      oldLeafId,
      targetId,
    );

    // Prepare event data - mutable so extensions can override
    let customInstructions = options.customInstructions;
    let replaceInstructions = options.replaceInstructions;
    let label = options.label;

    const preparation: TreePreparation = {
      targetId,
      oldLeafId,
      commonAncestorId,
      entriesToSummarize,
      userWantsSummary: options.summarize ?? false,
      ...(customInstructions === undefined ? {} : { customInstructions }),
      ...(replaceInstructions === undefined ? {} : { replaceInstructions }),
      ...(label === undefined ? {} : { label }),
    };

    // Set up abort controller for summarization
    this.branchSummaryAbortController = new AbortController();

    try {
      let extensionSummary: { summary: string; details?: unknown; usage?: Usage } | undefined;
      let fromExtension = false;

      // Emit session_before_tree event
      if (this.extensionRunnerValue.hasHandlers("session_before_tree")) {
        const result = (await this.extensionRunnerValue.emit({
          type: "session_before_tree",
          preparation,
          signal: this.branchSummaryAbortController.signal,
        })) as SessionBeforeTreeResult | undefined;

        if (result?.cancel) {
          return { cancelled: true };
        }

        if (result?.summary && options.summarize) {
          extensionSummary = result.summary;
          fromExtension = true;
        }

        // Allow extensions to override instructions and label
        if (result?.customInstructions !== undefined) {
          customInstructions = result.customInstructions;
        }
        if (result?.replaceInstructions !== undefined) {
          replaceInstructions = result.replaceInstructions;
        }
        if (result?.label !== undefined) {
          label = result.label;
        }
      }

      // Run default summarizer if needed
      let summaryText: string | undefined;
      let summaryDetails: unknown;
      let summaryUsage: Usage | undefined;
      if (options.summarize && entriesToSummarize.length > 0 && !extensionSummary) {
        const model = this.model;
        if (model === undefined) {
          throw new Error("No model available for summarization");
        }
        const { apiKey, headers, env } = await this.getSummarizationRequestAuth(model);
        const branchSummarySettings = this.settingsManager.getBranchSummarySettings();
        const result = await generateBranchSummary(entriesToSummarize, {
          model,
          ...(apiKey === undefined ? {} : { apiKey }),
          ...(headers === undefined ? {} : { headers }),
          ...(env === undefined ? {} : { env }),
          signal: this.branchSummaryAbortController.signal,
          ...(customInstructions === undefined ? {} : { customInstructions }),
          ...(replaceInstructions === undefined ? {} : { replaceInstructions }),
          reserveTokens: branchSummarySettings.reserveTokens,
          streamFn: this.agent.streamFunction,
          retry: this.settingsManager.getRetrySettings(),
          callbacks: this.summarizationRetryCallbacks({ source: "branchSummary" }),
        });
        if (result.aborted) {
          return { cancelled: true, aborted: true };
        }
        if (result.error) {
          throw new Error(result.error);
        }
        summaryText = result.summary;
        summaryUsage = result.usage;
        summaryDetails = {
          readFiles: result.readFiles || [],
          modifiedFiles: result.modifiedFiles || [],
        };
      } else if (extensionSummary) {
        summaryText = extensionSummary.summary;
        summaryDetails = extensionSummary.details;
        summaryUsage = extensionSummary.usage;
      }

      // Determine the new leaf position based on target type
      let newLeafId: string | null;
      let editorText: string | undefined;

      if (targetEntry.type === "message" && targetEntry.message.role === "user") {
        // User message: leaf = parent (null if root), text goes to editor
        newLeafId = targetEntry.parentId;
        editorText = contentText(targetEntry.message.content, "");
      } else if (targetEntry.type === "custom_message") {
        // Custom message: leaf = parent (null if root), text goes to editor
        newLeafId = targetEntry.parentId;
        editorText = contentText(targetEntry.content, "");
      } else {
        // Non-user message: leaf = selected node
        newLeafId = targetId;
      }

      // Switch leaf (with or without summary)
      // Summary is attached at the navigation target position (newLeafId), not the old branch
      let summaryEntry: BranchSummaryEntry | undefined;
      if (summaryText) {
        // Create summary at target position (can be null for root)
        const summaryId = this.sessionManager.branchWithSummary(
          newLeafId,
          summaryText,
          summaryDetails,
          fromExtension,
          summaryUsage,
        );
        summaryEntry = this.sessionManager.getEntry(summaryId) as BranchSummaryEntry;

        // Attach label to the summary entry
        if (label) {
          this.sessionManager.appendLabelChange(summaryId, label);
        }
      } else if (newLeafId === null) {
        // No summary, navigating to root - reset leaf
        this.sessionManager.resetLeaf();
      } else {
        // No summary, navigating to non-root
        this.sessionManager.branch(newLeafId);
      }

      // Attach label to target entry when not summarizing (no summary entry to label)
      if (label && !summaryText) {
        this.sessionManager.appendLabelChange(targetId, label);
      }

      // Update agent state
      const sessionContext = this.sessionManager.buildSessionContext();
      this.agent.state.messages = sessionContext.messages;

      // Emit session_tree event
      await this.extensionRunnerValue.emit({
        type: "session_tree",
        newLeafId: this.sessionManager.getLeafId(),
        oldLeafId,
        ...(summaryEntry === undefined ? {} : { summaryEntry }),
        ...(summaryText ? { fromExtension } : {}),
      });

      // Emit to custom tools

      return {
        cancelled: false,
        ...(editorText === undefined ? {} : { editorText }),
        ...(summaryEntry === undefined ? {} : { summaryEntry }),
      };
    } finally {
      this.branchSummaryAbortController = undefined;
    }
  }

  /**
   * Get all user messages from session for fork selector.
   */
  getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
    const entries = this.sessionManager.getEntries();
    const result: Array<{ entryId: string; text: string }> = [];

    for (const entry of entries) {
      if (entry.type !== "message") continue;
      if (entry.message.role !== "user") continue;

      const text = contentText(entry.message.content, "");
      if (text) {
        result.push({ entryId: entry.id, text });
      }
    }

    return result;
  }

  /**
   * Get session statistics. Aggregates over ALL session entries (including
   * history that was compacted away), so token/cost totals reflect what was
   * actually billed across the session.
   */
  getSessionStats(): SessionStats {
    let userMessages = 0;
    let assistantMessages = 0;
    let toolResults = 0;
    let totalMessages = 0;
    let toolCalls = 0;
    const usageTotals = createUsageTotals();

    for (const entry of this.sessionManager.getEntries()) {
      if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
        addUsageToTotals(usageTotals, entry.usage);
      }
      if (entry.type !== "message") continue;
      totalMessages++;
      const message = entry.message;
      if (message.role === "user") {
        userMessages++;
      } else if (message.role === "toolResult") {
        toolResults++;
        if (message.usage) {
          addUsageToTotals(usageTotals, message.usage);
        }
      } else if (message.role === "assistant") {
        assistantMessages++;
        const assistantMsg = message as AssistantMessage;
        if (Array.isArray(assistantMsg.content)) {
          toolCalls += assistantMsg.content.filter((c) => c.type === "toolCall").length;
        }
        addUsageToTotals(usageTotals, assistantMsg.usage);
      }
    }

    const contextUsage = this.getContextUsage();
    return {
      sessionFile: this.sessionFile,
      sessionId: this.sessionId,
      userMessages,
      assistantMessages,
      toolCalls,
      toolResults,
      totalMessages,
      tokens: {
        input: usageTotals.input,
        output: usageTotals.output,
        cacheRead: usageTotals.cacheRead,
        cacheWrite: usageTotals.cacheWrite,
        total:
          usageTotals.input + usageTotals.output + usageTotals.cacheRead + usageTotals.cacheWrite,
      },
      cost: usageTotals.cost,
      ...(contextUsage === undefined ? {} : { contextUsage }),
    };
  }

  getContextUsage(): ContextUsage | undefined {
    const model = this.model;
    if (!model) return undefined;

    const contextWindow = model.contextWindow ?? 0;
    if (contextWindow <= 0) return undefined;

    // After compaction, the last assistant usage reflects pre-compaction context size.
    // We can only trust usage from an assistant that responded after the latest compaction.
    // If no such assistant exists, context token count is unknown until the next LLM response.
    const branchEntries = this.sessionManager.getBranch();
    const latestCompaction = getLatestCompactionEntry(branchEntries);

    if (latestCompaction) {
      // Check if there's a valid assistant usage after the compaction boundary
      const compactionIndex = branchEntries.lastIndexOf(latestCompaction);
      let hasPostCompactionUsage = false;
      for (let i = branchEntries.length - 1; i > compactionIndex; i--) {
        const entry = branchEntries[i];
        if (entry?.type === "message" && entry.message.role === "assistant") {
          const assistant = entry.message;
          if (assistant.stopReason !== "aborted" && assistant.stopReason !== "error") {
            const contextTokens = calculateContextTokens(assistant.usage);
            if (contextTokens > 0) {
              hasPostCompactionUsage = true;
              break;
            }
          }
        }
      }

      if (!hasPostCompactionUsage) {
        return { tokens: null, contextWindow, percent: null };
      }
    }

    const estimate = estimateContextTokens(this.messages);
    const percent = (estimate.tokens / contextWindow) * 100;

    return {
      tokens: estimate.tokens,
      contextWindow,
      percent,
    };
  }

  /**
   * Export session to HTML.
   * @param outputPath Optional output path (defaults to session directory)
   * @returns Path to exported file
   */
  async exportToHtml(outputPath?: string): Promise<string> {
    const configuredThemeName = this.settingsManager.getTheme();
    const themeName =
      configuredThemeName && getThemeByName(configuredThemeName) ? configuredThemeName : undefined;

    // Create tool renderer if we have an extension runner (for custom tool HTML rendering)
    const toolRenderer: ToolHtmlRenderer = createToolHtmlRenderer({
      getToolDefinition: (name) => this.getToolDefinition(name),
      theme,
      cwd: this.sessionManager.getCwd(),
    });

    return await exportSessionToHtml(this.sessionManager, this.state, {
      ...(outputPath === undefined ? {} : { outputPath }),
      ...(themeName === undefined ? {} : { themeName }),
      toolRenderer,
    });
  }

  /**
   * Export the current session branch to a JSONL file.
   * Writes the session header followed by all entries on the current branch path.
   * @param outputPath Target file path. If omitted, generates a timestamped file in cwd.
   * @returns The resolved output file path.
   */
  exportToJsonl(outputPath?: string): string {
    const filePath = resolvePath(
      outputPath ?? `session-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`,
      process.cwd(),
    );
    const dir = dirname(filePath);
    if (!existsSync(dir)) {
      mkdirSync(dir, { recursive: true });
    }

    const header: SessionHeader = {
      type: "session",
      version: CURRENT_SESSION_VERSION,
      id: this.sessionManager.getSessionId(),
      timestamp: new Date().toISOString(),
      cwd: this.sessionManager.getCwd(),
    };

    const branchEntries = this.sessionManager.getBranch();
    const lines = [JSON.stringify(header)];

    // Re-chain parentIds to form a linear sequence
    let prevId: string | null = null;
    for (const entry of branchEntries) {
      const linear = { ...entry, parentId: prevId };
      lines.push(JSON.stringify(linear));
      prevId = entry.id;
    }

    writeFileSync(filePath, `${lines.join("\n")}\n`);
    return filePath;
  }

  // =========================================================================
  // Utilities
  // =========================================================================

  /**
   * Get text content of last assistant message.
   * Used by the focused message-copy action.
   * @returns Text content, or undefined if no assistant message exists
   */
  getLastAssistantText(): string | undefined {
    const lastAssistant = this.messages.toReversed().find((m) => {
      if (m.role !== "assistant") return false;
      const msg = m as AssistantMessage;
      // Skip aborted messages with no content
      if (msg.stopReason === "aborted" && msg.content.length === 0) return false;
      return true;
    });

    if (!lastAssistant) return undefined;

    let text = "";
    for (const content of (lastAssistant as AssistantMessage).content) {
      if (content.type === "text") {
        text += content.text;
      }
    }

    return text.trim() || undefined;
  }

  // =========================================================================
  // Extension System
  // =========================================================================

  createReplacedSessionContext(): ReplacedSessionContext {
    const context = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(this.extensionRunnerValue.createCommandContext()),
    ) as ReplacedSessionContext;
    context.sendMessage = (message, options) => this.sendCustomMessage(message, options);
    context.sendUserMessage = (content, options) => this.sendUserMessage(content, options);
    return context;
  }

  /**
   * Check if extensions have handlers for a specific event type.
   */
  hasExtensionHandlers(eventType: string): boolean {
    return this.extensionRunnerValue.hasHandlers(eventType);
  }

  /**
   * Get the extension runner (for setting UI context and error handlers).
   */
  get extensionRunner(): ExtensionRunner {
    return this.extensionRunnerValue;
  }
}
