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
  StreamFn,
  ThinkingLevel,
} from "@synthryn/sypi-agent-core";
import {
  type Api,
  type AssistantMessage,
  type AuthResult,
  type CacheRetention,
  type Context,
  type ImageContent,
  type Model,
  type ProviderHeaders,
  type TextContent,
  type Transport,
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
import type { ProfileContext, ProfileIdentity } from "./profile-context.ts";
import { getThemeByName, theme } from "../modes/interactive/theme/theme.ts";
import { stripFrontmatter } from "../utils/frontmatter.ts";
import { resolvePath } from "../utils/paths.ts";
import { sleep } from "../utils/sleep.ts";
import {
  AUTH_HEADER_REQUIRES_API_KEY,
  formatNoApiKeyFoundMessage,
  formatNoModelSelectedMessage,
} from "./auth-guidance.ts";
import { AgentSessionToolResultPolicy } from "./agent-session-tool-results.ts";
import { formatAuthExpiryBanner, formatAuthNote, readAuthNote } from "./auth-note.ts";
import { readCatalog } from "./catalog/index.ts";
import { createCheapQueryHost } from "./cheap-query.ts";
import { createLocalTelemetryHooks, localTelemetryEntryRenderer } from "./local-telemetry.ts";
import { TELEMETRY_SUMMARY_ENTRY_TYPE } from "./local-telemetry-summary.ts";
import { createLiveSideRequestPrefix, type LiveSideRequestPrefix } from "./side-request.ts";
import type { PromptCacheAuditSummary } from "./prompt-cache-audit.ts";
import { runSessionDigest } from "./digest.ts";
import { EffortPreferences, THINKING_LEVELS } from "./effort.ts";
import {
  readBashTimeoutProfile,
  readBashOutputMinimizerEnabled,
  readInputFillerEnabled,
  readProfileBlock,
  readProfileToolNames,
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
import { permissionRequestBoard } from "./tui/selection.ts";
import type { SessionMode } from "./session-mode.ts";
import { CheckpointLifecycle, type CheckpointLifecycleHost } from "./checkpoint-lifecycle.ts";
import { CHECKPOINT_SESSION_ENTRY_TYPE, lastSessionEntryId } from "./checkpoint-session.ts";
import { deriveIntentLabel } from "./checkpoint-store.ts";
import { type BashResult, executeBashWithOperations } from "./bash-executor.ts";
import {
  type CompactionResult,
  calculateContextTokens,
  estimateContextTokens,
  readCompactionCut,
} from "./compaction/index.ts";
import { CompactionController } from "./compaction-controller.ts";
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
  type ModelSelectSource,
  type ReplacedSessionContext,
  type SessionStartEvent,
  type ShutdownHandler,
  type ToolDefinition,
  type ToolInfo,
  wrapRegisteredTools,
} from "./extensions/index.ts";
import { emitSessionShutdownEvent } from "./extensions/runner.ts";
import { STALE_EXTENSION_CONTEXT_MESSAGE } from "./extensions/runtime-types.ts";
import type { CheapQueryHost, ProviderAuthHost } from "./extensions/types.ts";
import { createExtensionOAuthHost } from "./extension-oauth-host.ts";
import type { ContextAppendAdmission } from "./context-append.ts";
import {
  CONTEXT_INSTRUCTION_ENTRY_TYPE,
  ContextInstructionReconciler,
  contextInstructionDetails,
  parseContextInstructionDetails,
  renderContextInstructionChanges,
  type ContextInstructionChange,
  type PersistedContextInstructionChange,
} from "./context-files.ts";
import type { PermissionApprovalHost } from "./permission-approval-host.ts";
import {
  AgentSessionLifecycle,
  type AgentSessionEvent,
  type AgentSessionEventListener,
} from "./agent-session-lifecycle.ts";
import { DebugTraceRecorder, type DebugTraceEntry } from "./debug-trace.ts";
import { AgentSessionTreeController } from "./agent-session-tree.ts";
import { createToolResultVirtualReadResolver, type ToolResultLedgerEntry } from "./tool-results.ts";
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
import * as sessionPrompt from "./session-prompt.ts";
import { dumpPrompt } from "./prompt-dump.ts";
import {
  type BranchSummaryEntry,
  type SessionManager,
  CURRENT_SESSION_VERSION,
  getLatestCompactionEntry,
  type SessionHeader,
} from "./session-manager.ts";

import type { SettingsManager } from "./settings-manager.ts";
import { findUnknownSlashCommand, type SlashCommandInfo } from "./slash-commands.ts";
import { createSyntheticSourceInfo, type SourceInfo } from "./source-info.ts";
import type { StatuslineLiveHooks } from "./statusline-live-hooks.ts";
import { type BuildSystemPromptOptions, buildSystemPrompt } from "./system-prompt.ts";
import { type BashOperations, createLocalBashOperations } from "./tools/bash.ts";
import {
  applyWorkingIntent,
  createAllToolDefinitions,
  createAskUserToolDefinition,
  createSubagentToolDefinition,
  type AskUserToolAdapter,
  type SubagentToolAdapter,
} from "./tools/index.ts";
import { createToolDefinitionFromAgentTool } from "./tools/tool-definition-wrapper.ts";
import { addUsageToTotals, createUsageTotals } from "./usage-totals.ts";
import { getProviderPricingNotice } from "./provider-pricing.ts";

export type { AgentSessionEvent, AgentSessionEventListener } from "./agent-session-lifecycle.ts";
export type { DebugTraceEntry } from "./debug-trace.ts";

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

function contextInstructionTouchPaths(
  toolName: string,
  input: Record<string, unknown>,
  details: unknown,
): string[] {
  if (toolName !== "read" && toolName !== "write" && toolName !== "edit") return [];
  const paths: string[] = [];
  const add = (value: unknown): void => {
    if (typeof value !== "string") return;
    const path = value.trim();
    if (path !== "") paths.push(path);
  };
  add(input["path"]);
  add(input["file_path"]);
  if (toolName === "edit" && typeof details === "object" && details !== null) {
    const changes = Reflect.get(details, "changes");
    if (Array.isArray(changes)) {
      for (const change of changes) {
        if (typeof change === "object" && change !== null) add(Reflect.get(change, "path"));
      }
    }
  }
  return [...new Set(paths)];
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
  /** Immutable profile snapshot shared by this runtime generation. */
  profileContext?: ProfileContext;
}

export type { ContextRuntimeSnapshot } from "./context-runtime-snapshot.ts";

function freezeContextRuntimeValue<T>(value: T, seen = new WeakSet()): T {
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
  prompt?: (
    text: string,
    options?: { deliverAs?: "steer" | "followUp"; images?: ImageContent[] },
  ) => Promise<void>;
  abortHandler?: () => void;
  shutdownHandler?: ShutdownHandler;
  onError?: ExtensionErrorListener;
  /**
   * The host's built-in statusline, bound like an extension but owned by the
   * package. Held on the session rather than the runner so a reload's
   * replacement runner inherits it before it emits `session_start` — the event
   * the statusline claims the footer row on.
   */
  coreStatuslineLiveHooks?: StatuslineLiveHooks;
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

type PendingUserMessage = {
  readonly message: AgentMessage;
  readonly order: number;
  readonly text: string;
  readonly source: "composer" | "extension";
};

export class AgentSession {
  readonly agent: Agent;
  readonly sessionManager: SessionManager;
  readonly settingsManager: SettingsManager;

  private readonly lifecycle: AgentSessionLifecycle;
  private readonly debugTrace = new DebugTraceRecorder();
  private eventListeners: AgentSessionEventListener[] = [];

  /** Tracks pending steering messages for UI display and exact queue mutation. */
  private steeringMessages: PendingUserMessage[] = [];
  /** Tracks pending follow-up messages for UI display and exact queue mutation. */
  private followUpMessages: PendingUserMessage[] = [];
  private nextQueueOrder = 0;
  /** Messages queued to be included with the next user prompt as context ("asides"). */
  private pendingNextTurnMessages: CustomMessage[] = [];

  // Compaction state
  private readonly compactionController: CompactionController;
  private readonly sessionTreeController: AgentSessionTreeController;
  private readonly contextTurnPolicy = new ContextTurnPolicy();

  // Retry state
  private retryAbortController: AbortController | undefined = undefined;
  private retryAttemptValue = 0;
  private failoverModelIndexValue = 0;
  private readonly failoverModelKeys = new Set<string>();
  private abortRequested = false;

  // Bash execution state
  private readonly bashAbortControllers = new Set<AbortController>();
  private pendingBashMessages: BashExecutionMessage[] = [];

  // Extension system
  private extensionRunnerValue!: ExtensionRunner;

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
  private coreStatuslineLiveHooks?: StatuslineLiveHooks;
  /** Provider ids registered through the extension binding, so reload can
   *  unregister the ones a removed/disabled extension leaves behind. */
  private readonly extensionProviderIds = new Set<string>();
  private readonly providerAuth: ProviderAuthHost | undefined;
  private readonly contextAppendAdmission: ContextAppendAdmission | undefined;
  private readonly permissionApprovalHost: PermissionApprovalHost | undefined;
  private readonly permissionAuthorityService: PermissionAuthorityService | undefined;
  private readonly profileContextValue: ProfileContext | undefined;
  private profileSwitchHandler: ((name: string) => Promise<void>) | undefined;

  private modelRuntimeValue: ModelRuntime;
  private providerPricingNoticeKey: string | undefined;
  private agentDir: string;
  private readonly projectWriteAuthority: ProjectWriteAuthority;
  private readonly effortPreferences: EffortPreferences;
  private preferredThinkingLevel?: ThinkingLevel;
  private unsubscribeEffortPreferences?: (() => void) | undefined;
  private readonly toolResultPolicy: AgentSessionToolResultPolicy;
  private readonly cheapQueryHost: CheapQueryHost;
  private liveSideRequestPrefix: LiveSideRequestPrefix | undefined;
  private contextRuntimeSnapshot: ContextRuntimeSnapshot | undefined;
  private readonly checkpointLifecycle?: CheckpointLifecycle | undefined;
  private readonly contextInstructionReconciler: ContextInstructionReconciler;
  private readonly pendingContextInstructionTouches = new Set<string>();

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
    const restoredContextInstructions: PersistedContextInstructionChange[] = [];
    for (const entry of this.sessionManager.getBranch()) {
      if (entry.type !== "custom_message" || entry.customType !== CONTEXT_INSTRUCTION_ENTRY_TYPE) {
        continue;
      }
      const details = parseContextInstructionDetails(entry.details);
      if (details !== undefined) restoredContextInstructions.push(...details.changes);
    }
    this.contextInstructionReconciler = new ContextInstructionReconciler({
      cwd: this.cwd,
      baseline: this.resourceLoaderValue.getAgentsFiles().agentsFiles,
      restored: restoredContextInstructions,
    });
    this.lifecycle = new AgentSessionLifecycle({
      agent: this.agent,
      sessionManager: this.sessionManager,
      settingsManager: this.settingsManager,
      cwd: this.cwd,
      agentDir: this.agentDir,
      extensionRunner: () => this.extensionRunnerValue,
      emitExtensionEvent: (event) => this.emitExtensionEvent(event),
      checkpointLifecycle: () => this.checkpointLifecycle,
      onQueuedUserMessageStart: (message) => {
        const steeringIndex = this.steeringMessages.findIndex((entry) => entry.message === message);
        if (steeringIndex !== -1) {
          this.steeringMessages.splice(steeringIndex, 1);
          this.emitQueueUpdate();
          return;
        }
        const followUpIndex = this.followUpMessages.findIndex((entry) => entry.message === message);
        if (followUpIndex !== -1) {
          this.followUpMessages.splice(followUpIndex, 1);
          this.emitQueueUpdate();
        }
      },
      resetOverflowRecovery: () => this.compactionController.resetOverflowRecovery(),
      retryAttempt: () => this.retryAttemptValue,
      resetRetryAttempt: () => {
        this.retryAttemptValue = 0;
      },
      isRetryableError: (message) => this.isRetryableError(message),
      hasFailoverPath: () => this.hasFailoverPath(),
      navigateToEntry: async (entryId) => {
        await this.navigateTree(entryId, { summarize: false }, true);
      },
    });
    this.toolResultPolicy = new AgentSessionToolResultPolicy({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: () => this.settingsManager.isProjectTrusted(),
    });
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
    this.cheapQueryHost = createCheapQueryHost({
      enabled: () => process.env["SYPI_OFFLINE"] === undefined,
      getLivePrefix: () => this.resolveLiveSideRequestPrefix(),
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
      redact: (text) => this.toolResultPolicy.redactText(text),
    });
    this.extensionRunnerRef = config.extensionRunnerRef;
    this.subagentToolAdapter = config.subagentToolAdapter;
    this.askUserToolAdapter = config.askUserToolAdapter;
    this.providerAuth = config.providerAuth;
    this.contextAppendAdmission = config.contextAppendAdmission;
    this.profileContextValue = config.profileContext;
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

    this.compactionController = new CompactionController({
      agent: this.agent,
      sessionManager: this.sessionManager,
      settingsManager: this.settingsManager,
      cwd: () => this.cwd,
      agentDir: () => this.agentDir,
      currentModel: () => this.model,
      thinkingLevel: () => this.thinkingLevel,
      modelRuntime: () => this.modelRuntimeValue,
      extensionRunner: () => this.extensionRunnerValue,
      emit: (event) => this.emit(event),
      abort: () => this.abort(),
      disconnectFromAgent: () => this.disconnectFromAgent(),
      reconnectToAgent: () => this.reconnectToAgent(),
      setModel: (model) => this.setModel(model),
      getRequiredRequestAuth: (model) => this.getRequiredRequestAuth(model),
      getSummarizationRequestAuth: (model) => this.getSummarizationRequestAuth(model),
      summarizationPrefix: () => this.resolveLiveSideRequestPrefix(),
      summarizationStreamFunction: () => this.summarizationStreamFunction(),
      summarizationRetryCallbacks: (source) => this.summarizationRetryCallbacks(source),
      sendCustomMessage: (message) => this.sendCustomMessage(message),
      notify: (message, type) => this.extensionUIContext?.notify(message, type),
    });
    this.sessionTreeController = new AgentSessionTreeController({
      agent: this.agent,
      sessionManager: this.sessionManager,
      settingsManager: this.settingsManager,
      currentModel: () => this.model,
      extensionRunner: () => this.extensionRunnerValue,
      isStreaming: () => this.isStreaming,
      getSummarizationRequestAuth: (model) => this.getSummarizationRequestAuth(model),
      summarizationRetryCallbacks: (source) => this.summarizationRetryCallbacks(source),
    });
    // Always subscribe to agent events for internal handling
    // (session persistence, extensions, auto-compaction, retry logic)
    this.lifecycle.subscribe((event) => this.debugTrace.record(event));
    this.lifecycle.connect();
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

  get profileIdentity(): ProfileIdentity | undefined {
    const context = this.profileContextValue;
    return context === undefined
      ? undefined
      : {
          name: context.profileName,
          revision: context.revision,
          runtimeGeneration: context.runtimeGeneration,
        };
  }

  setProfileSwitchHandler(handler?: (name: string) => Promise<void>): void {
    this.profileSwitchHandler = handler;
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
    return this.toolResultPolicy.getLedger();
  }

  /** Recent lifecycle timings without prompts, tool arguments, or tool results. */
  getDebugTrace(): readonly DebugTraceEntry[] {
    return this.debugTrace.snapshot();
  }

  /** Session-bounded lifecycle history without prompts, tool arguments, or tool results. */
  getDebugTraceHistory(): readonly DebugTraceEntry[] {
    return this.debugTrace.snapshotHistory();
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

  /** Retarget cached context when model selection changed after its provider request. */
  private resolveLiveSideRequestPrefix(): LiveSideRequestPrefix | undefined {
    const prefix = this.liveSideRequestPrefix;
    const model = this.model;
    if (prefix === undefined || model === undefined || modelsAreEqual(prefix.model, model)) {
      return prefix;
    }
    return createLiveSideRequestPrefix(model, prefix.context, {
      providerCacheKey: prefix.providerCacheKey,
      cacheRetention: prefix.cacheRetention,
      transport: prefix.transport,
    });
  }

  private summarizationStreamFunction(): StreamFn {
    const stream = this.agent.streamFunction;
    return async (model, context, options) => {
      try {
        return await stream(model, context, options);
      } finally {
        // Compaction changes the resident context; neither the old conversation nor
        // the auxiliary summary request is a valid prefix for later side requests.
        this.liveSideRequestPrefix = undefined;
      }
    };
  }

  /** SDK context assembly calls this only after extension transforms and pair sanitization. */
  captureContextRuntimeSnapshot(
    messages: readonly AgentMessage[],
    promptCacheAudit?: PromptCacheAuditSummary,
  ): void {
    this.contextRuntimeSnapshot = freezeContextRuntimeValue({
      systemPrompt: this.agent.state.systemPrompt,
      systemPromptOptions: structuredClone(this.baseSystemPromptOptions),
      messages: structuredClone(messages),
      ...(promptCacheAudit === undefined
        ? {}
        : { promptCacheAudit: structuredClone(promptCacheAudit) }),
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
      compactionPending: this.compactionController.isActive,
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
      if (cause instanceof Error && cause.message === AUTH_HEADER_REQUIRES_API_KEY) {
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
          ? { prompt: async (title, options) => await permissionRequestBoard(ctx, title, options) }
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
      const finalResult = this.toolResultPolicy.apply({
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
        isError,
        authorityContext.isProjectTrusted(),
        // Which MCP server produced this content lives in the call arguments.
        args as Record<string, unknown>,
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

      if (!isError && authorityContext.isProjectTrusted()) {
        for (const path of contextInstructionTouchPaths(
          toolCall.name,
          args as Record<string, unknown>,
          result.details,
        )) {
          this.pendingContextInstructionTouches.add(path);
        }
      }

      const terminate = this.lifecycle.hasPendingConversationRewind;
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

  private installAgentNextTurnRefresh(): void {
    const previousPrepareNextTurnWithContext =
      this.agent.prepareNextTurnWithContext ??
      (this.agent.prepareNextTurn
        ? async (_turn: PrepareNextTurnContext, signal?: AbortSignal) =>
            await this.agent.prepareNextTurn?.(signal)
        : undefined);
    this.agent.prepareNextTurnWithContext = async (turn, signal) => {
      const previousSnapshot = await previousPrepareNextTurnWithContext?.(turn, signal);
      const previousContext = previousSnapshot?.context ?? turn.context;
      let contextInstructionMessage: CustomMessage | undefined;
      if (signal?.aborted !== true) {
        const changes = this.contextInstructionReconciler.takeInitialChanges();
        if (this.pendingContextInstructionTouches.size > 0) {
          const touchedPaths = [...this.pendingContextInstructionTouches];
          this.pendingContextInstructionTouches.clear();
          changes.push(
            ...this.contextInstructionReconciler.reconcileTouched(
              touchedPaths,
              this.settingsManager.isProjectTrusted(),
            ),
          );
        }
        contextInstructionMessage = this.appendContextInstructionChanges(changes);
      }

      return {
        ...previousSnapshot,
        context: {
          ...previousContext,
          systemPrompt: this.systemPromptOverride ?? this.baseSystemPrompt,
          messages:
            contextInstructionMessage === undefined
              ? previousContext.messages
              : [...previousContext.messages, contextInstructionMessage],
          tools: this.agent.state.tools.slice(),
        },
        model: this.agent.state.model,
        thinkingLevel: this.agent.state.thinkingLevel,
      };
    };
  }

  private appendContextInstructionChanges(
    changes: readonly ContextInstructionChange[],
  ): CustomMessage | undefined {
    if (changes.length === 0) return undefined;
    const details = contextInstructionDetails(changes);
    this.liveSideRequestPrefix = undefined;
    const message = {
      role: "custom" as const,
      customType: CONTEXT_INSTRUCTION_ENTRY_TYPE,
      content: renderContextInstructionChanges(changes, this.cwd),
      display: false,
      details,
      timestamp: Date.now(),
    } satisfies CustomMessage;
    this.agent.state.messages.push(message);
    this.sessionManager.appendCustomMessageEntry(
      message.customType,
      message.content,
      message.display,
      message.details,
    );
    return message;
  }

  /** Emit an event to all listeners */
  private emit(event: AgentSessionEvent): void {
    this.lifecycle.emit(event);
  }

  /** Keep the extension-event seam overridable for host integrations and tests. */
  private emitExtensionEvent(event: AgentEvent): Promise<void> {
    return this.lifecycle.emitExtensionEvent(event);
  }

  private emitQueueUpdate(): void {
    this.emit({
      type: "queue_update",
      steering: this.steeringMessages.map((entry) => entry.text),
      followUp: this.followUpMessages.map((entry) => entry.text),
    });
  }

  /** Snapshot the outgoing tree after fork cancellation checks and before runtime replacement. */
  async checkpointBeforeFork(entryId: string): Promise<void> {
    await this.lifecycle.checkpointBeforeFork(entryId);
  }

  /**
   * Subscribe to agent events.
   * Session persistence is handled internally (saves messages on message_end).
   * Multiple listeners can be added. Returns unsubscribe function for this listener.
   */
  subscribe(listener: AgentSessionEventListener): () => void {
    return this.lifecycle.subscribe(listener);
  }

  /**
   * Temporarily disconnect from agent events.
   * User listeners are preserved and will receive events again after resubscribe().
   * Used internally during operations that need to pause event processing.
   */
  private disconnectFromAgent(): void {
    this.lifecycle.disconnect();
  }

  /**
   * Reconnect to agent events after disconnectFromAgent().
   * Preserves all existing listeners.
   */
  private reconnectToAgent(): void {
    this.lifecycle.connect();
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

    this.extensionRunnerValue.invalidate(STALE_EXTENSION_CONTEXT_MESSAGE);
    this.lifecycle.dispose();
    this.unsubscribeEffortPreferences?.();
    this.unsubscribeEffortPreferences = undefined;
    this.toolResultPolicy.clear();
    cleanupSessionResources(this.sessionId);
  }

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
    return this.lifecycle.isAgentRunActive;
  }

  /**
   * Whether the session has no work in flight: no agent run and no compaction
   * or branch summarization. Retries and queued continuations run inside the
   * agent run, so the run flag already covers them; manual compaction does not,
   * and callers that shut down or send on idle must not race it.
   */
  get isIdle(): boolean {
    return !this.lifecycle.isAgentRunActive && !this.isCompacting;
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

  /** Reapply the active profile's tool list without rebuilding session authority or quarantine. */
  refreshProfileTools(): void {
    this.refreshToolRegistry({
      activeToolNames: this.initialActiveToolNames,
      includeAllExtensionTools: true,
    });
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
    return this.compactionController.isActive || this.sessionTreeController.isActive;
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
    const profilePromptOverrides = sessionPrompt.readProfilePromptOverrides({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });
    const appendSystemPrompt = [
      ...loaderAppendSystemPrompt,
      ...(profilePromptOverrides.append === undefined ? [] : [profilePromptOverrides.append]),
    ].join("\n\n");
    const loadedSkills = this.resourceLoaderValue.getSkills().skills;
    const loadedContextFiles = this.resourceLoaderValue.getAgentsFiles().agentsFiles;
    const profilePromptGuidelines = sessionPrompt.readProfilePromptGuidelines({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });

    this.baseSystemPromptOptions = {
      cwd: this.cwd,
      skills: loadedSkills,
      contextFiles: loadedContextFiles,
      ...(profilePromptOverrides.custom === undefined && loaderSystemPrompt === undefined
        ? {}
        : { customPrompt: profilePromptOverrides.custom ?? loaderSystemPrompt }),
      ...(appendSystemPrompt.length === 0 ? {} : { appendSystemPrompt }),
      selectedTools: validToolNames,
      toolSnippets,
      promptGuidelines,
      ...(profilePromptGuidelines === undefined ? {} : { profilePromptGuidelines }),
    };
    return buildSystemPrompt(this.baseSystemPromptOptions);
  }

  private async runAgentPrompt(messages: AgentMessage | AgentMessage[]): Promise<void> {
    this.resetFailoverState();
    if (!this.lifecycle.isAgentRunActive) this.abortRequested = false;
    this.lifecycle.beginAgentRun();
    try {
      await this.agent.prompt(messages);
      while (!this.abortRequested && (await this.handlePostAgentRun())) {
        await this.agent.continue();
      }
    } finally {
      this.systemPromptOverride = undefined;
      this.flushPendingBashMessages();
      await this.lifecycle.settleAgentRun();
      this.abortRequested = false;
    }
  }

  private async handlePostAgentRun(): Promise<boolean> {
    const msg = this.lifecycle.consumeLastAssistantMessage();
    if (!msg) {
      return false;
    }

    const isRetryable = this.isRetryableError(msg);
    if (isRetryable && (await this.prepareRetry(msg))) {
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

    if (isRetryable && (await this.prepareFailover())) {
      return true;
    }

    if (await this.compactionController.checkCompaction(msg)) {
      return true;
    }

    // The agent loop drains both queues before emitting agent_end. Any messages
    // here were queued by agent_end extension handlers and need a continuation.
    return this.agent.hasQueuedMessages();
  }

  /**
   * Send a prompt to the agent.
   * - Handles extension commands (registered via api.registerCommand) immediately, even during streaming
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
    let claimedRunSlot = false;

    try {
      // Handle extension commands first (execute immediately, even during streaming)
      // Extension commands manage their own LLM interaction via api.sendMessage()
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
          // A catalog match beats the generic hint: naming the extension and
          // why it is not live is more actionable than a spelling guess.
          const hint =
            this.describeUnavailableCommand(unknownCommand.name) ??
            (unknownCommand.suggestion === undefined
              ? " - check the name, or drop the leading / to send it as a message"
              : ` - did you mean /${unknownCommand.suggestion}?`);
          this.extensionRunnerValue
            .createContext()
            .ui.notify(`command: unknown command /${unknownCommand.name}${hint}`, "warning");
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

      // Expand skill commands (/skill:name or $name args) and prompt templates (/template args)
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
          await this.queueFollowUp(
            expandedText,
            currentImages,
            inputSource === "extension" ? "extension" : "composer",
          );
        } else {
          await this.queueSteer(
            expandedText,
            currentImages,
            inputSource === "extension" ? "extension" : "composer",
          );
        }
        preflightResult?.(true);
        return;
      }

      // Claim the run slot before the awaits below (auth check, compaction
      // check, before_agent_start): the active run slot is otherwise only claimed in
      // runAgentPrompt, so a concurrent prompt()/sendCustomMessage(triggerTurn)
      // arriving during preflight would pass the gate and start a second run.
      this.lifecycle.beginAgentRun();
      this.abortRequested = false;
      claimedRunSlot = true;

      // Flush any pending bash messages before the new prompt
      this.flushPendingBashMessages();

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

      this.notifyProviderPricingStatus();

      // Check if we need to compact before sending (catches aborted responses).
      // The user's new prompt is sent below, so do not call agent.continue() here.
      const lastAssistant = this.lifecycle.findLastAssistantMessage();
      if (lastAssistant) {
        await this.compactionController.checkCompaction(lastAssistant, false);
      }

      // Build messages array (custom message if any, then user message)
      messages = [];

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

      const coreSystemPrompt = sessionPrompt.composeSessionPrompt(
        this.baseSystemPrompt,
        this.model.id,
        sessionPrompt.readSessionPromptSwitches({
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
      if (claimedRunSlot) {
        this.lifecycle.releaseAgentRun();
      }
      preflightResult?.(false);
      throw error;
    }

    if (!messages) {
      if (claimedRunSlot) {
        this.lifecycle.releaseAgentRun();
      }
      return;
    }

    preflightResult?.(true);
    await this.runAgentPrompt(messages);
  }

  /**
   * A trailing clause for the unknown-command warning when the typed name
   * matches a catalog entry: the product knows an extension for it, so a
   * bare "unknown command" reads as a bug rather than a missing add-on.
   * Checked in this order because a load failure is the most specific fact
   * available, then an explicit disable, then (for a non-core entry) the
   * package simply never having been installed. Undefined when the name
   * matches nothing in the catalog, so the caller falls back to the generic
   * spelling hint.
   */
  private describeUnavailableCommand(name: string): string | undefined {
    const catalog = readCatalog(this.cwd, this.settingsManager.isProjectTrusted());
    const entry = catalog.extensions.find((candidate) => candidate.name === name);
    if (entry === undefined) return undefined;
    // Package directory names mirror the unscoped npm name throughout this
    // tree (@synthryn/sypi-plan -> sypi-plan), so a path segment match is
    // reliable without needing a second lookup table.
    const packageDirName = entry.extension.split("/").at(-1) ?? entry.extension;
    const matchesPackage = (path: string): boolean =>
      path.includes(`/${packageDirName}/`) || path.endsWith(`/${packageDirName}`);
    const failed = this.resourceLoaderValue
      .getExtensions()
      .errors.find(({ path }) => matchesPackage(path));
    if (failed !== undefined) {
      return ` - the "${entry.name}" extension (${entry.extension}) failed to load: ${failed.error}`;
    }
    const disabled = this.resourceLoaderValue.getDisabledExtensionPaths?.().some(matchesPackage);
    if (disabled === true) {
      return ` - the "${entry.name}" extension (${entry.extension}) is installed but not enabled`;
    }
    if (entry.core !== true) {
      return ` - the "${entry.name}" extension (${entry.extension}) is not installed`;
    }
    return ` - the "${entry.name}" extension (${entry.extension}) is bundled but is not currently registering this command`;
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
      const profileSwitchHandler = this.profileSwitchHandler;
      if (profileSwitchHandler === undefined) {
        setActiveProfile(this.agentDir, name);
        await this.reload();
        this.extensionRunnerValue.createContext().ui.notify(`profile: ${name}`, "info");
      } else {
        context.ui.notify(`profile: ${name}`, "info");
        await profileSwitchHandler(name);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (this.profileSwitchHandler === undefined) {
        context.ui.notify(message, "error");
      } else {
        this.extensionUIContext?.notify(message, "error");
      }
    }
    return true;
  }

  /**
   * Try to execute an extension command. Returns true if command was found and executed.
   */
  private async tryExecuteExtensionCommand(text: string): Promise<boolean> {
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
   * Expand skill commands (/skill:name or $name args) to their full content.
   * Returns the expanded text, or the original text if not a skill command or skill not found.
   * Emits errors via extension runner if file read fails.
   */
  private expandSkillCommand(text: string): string {
    if (!text.startsWith("/skill:") && !text.startsWith("$")) return text;

    const spaceIndex = text.indexOf(" ");
    const skillPrefixLength = text.startsWith("/skill:") ? 7 : 1;
    const skillName =
      spaceIndex === -1 ? text.slice(skillPrefixLength) : text.slice(skillPrefixLength, spaceIndex);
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
  private async queueSteer(
    text: string,
    images?: ImageContent[],
    source: PendingUserMessage["source"] = "composer",
  ): Promise<void> {
    const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }
    const message = {
      role: "user",
      content,
      timestamp: Date.now(),
    } satisfies AgentMessage;
    this.steeringMessages.push({ message, order: this.nextQueueOrder++, text, source });
    this.emitQueueUpdate();
    this.agent.steer(message);
  }

  /**
   * Internal: Queue a follow-up message (already expanded, no extension command check).
   */
  private async queueFollowUp(
    text: string,
    images?: ImageContent[],
    source: PendingUserMessage["source"] = "composer",
  ): Promise<void> {
    const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
    if (images) {
      content.push(...images);
    }
    const message = {
      role: "user",
      content,
      timestamp: Date.now(),
    } satisfies AgentMessage;
    this.followUpMessages.push({ message, order: this.nextQueueOrder++, text, source });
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
    if (this.lifecycle.isAgentRunActive) {
      this.abortRequested = !this.hasOnlyExtensionQueuedMessages();
    }
    this.agent.abort();
    await this.waitForIdle();
  }

  private hasOnlyExtensionQueuedMessages(): boolean {
    const queued = [...this.steeringMessages, ...this.followUpMessages];
    return queued.length > 0 && queued.every((entry) => entry.source === "extension");
  }

  async waitForIdle(): Promise<void> {
    // Only the agent run resolves this wait (see resolveIdleWaitIfIdle), so it
    // gates on the run rather than on isIdle: compaction is awaited by whoever
    // started it, and waiting for it here would deadlock compact(), which
    // aborts the session before claiming the compaction slot.
    await this.lifecycle.waitForIdle();
  }

  private async emitModelSelect(
    nextModel: Model<Api>,
    previousModel: Model<Api> | undefined,
    source: ModelSelectSource,
  ): Promise<void> {
    if (modelsAreEqual(previousModel, nextModel)) return;
    await this.extensionRunnerValue.emit({
      type: "model_select",
      model: nextModel,
      previousModel,
      source,
    });
  }

  private notifyProviderPricingStatus(): void {
    const model = this.model;
    if (model === undefined) {
      this.providerPricingNoticeKey = undefined;
      return;
    }

    const notice = getProviderPricingNotice(model);
    if (notice === undefined) {
      this.providerPricingNoticeKey = undefined;
      return;
    }
    if (!this.extensionRunnerValue.hasUI() || notice.key === this.providerPricingNoticeKey) return;

    this.providerPricingNoticeKey = notice.key;
    this.extensionRunnerValue.getUIContext().notify(notice.message, "warning");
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
    this.notifyProviderPricingStatus();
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
    this.notifyProviderPricingStatus();

    return { model: nextModel, thinkingLevel: this.thinkingLevel };
  }

  /**
   * Set thinking level.
   * Clamps to model capabilities based on available thinking levels.
   * Saves to session and settings only if the level actually changes.
   */
  setThinkingLevel(level: ThinkingLevel): void {
    const availableLevels = this.getAvailableThinkingLevels();
    const effectiveLevel = availableLevels.includes(level) ? level : this.clampThinkingLevel(level);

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
    if (!this.model) return [...THINKING_LEVELS];
    return getSupportedThinkingLevels(this.model) as ThinkingLevel[];
  }

  /**
   * Check if current model supports thinking/reasoning.
   */
  supportsThinking(): boolean {
    return !!this.model?.reasoning;
  }

  private getThinkingLevelForModelSwitch(): ThinkingLevel {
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

  /**
   * Manually compact the session context.
   * Aborts current agent operation first.
   * @param customInstructions Optional instructions for the compaction summary
   */
  async compact(customInstructions?: string): Promise<CompactionResult> {
    return await this.compactionController.compact(customInstructions);
  }

  /**
   * Cancel in-progress compaction (manual or auto).
   */
  abortCompaction(): void {
    this.compactionController.abortCompaction();
  }

  /**
   * Cancel in-progress branch summarization.
   */
  abortBranchSummary(): void {
    this.sessionTreeController.abortBranchSummary();
  }

  /**
   * Set whether auto-compaction is enabled and persist it to settings.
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
    this.extensionRunnerValue.bindPrompt(
      bindings.prompt ??
        ((text, options) =>
          this.prompt(text, {
            source: "extension",
            ...(options?.deliverAs === undefined ? {} : { streamingBehavior: options.deliverAs }),
            ...(options?.images === undefined ? {} : { images: options.images }),
          })),
    );
    if (bindings.abortHandler !== undefined) {
      this.extensionAbortHandler = bindings.abortHandler;
    }
    if (bindings.shutdownHandler !== undefined) {
      this.extensionShutdownHandler = bindings.shutdownHandler;
    }
    if (bindings.onError !== undefined) {
      this.extensionErrorListener = bindings.onError;
    }
    if (bindings.coreStatuslineLiveHooks !== undefined) {
      this.coreStatuslineLiveHooks = bindings.coreStatuslineLiveHooks;
    }

    this.applyExtensionBindings(this.extensionRunnerValue);
    this.compactionController.initializeCompactionRules();
    // Before the handlers run, so a session never inherits the previous one's recorded
    // rejections or a bypass someone left on.
    this.extensionRunnerValue.resetAuthoritySession();
    this.runOptionalExtensionLifecycle();
    await this.surfaceAuthNote();
    await this.extensionRunnerValue.emit(this.sessionStartEvent);
    this.notifyProviderPricingStatus();
    await this.runSessionDigest();
    await this.extendResourcesFromExtensions(
      this.sessionStartEvent.reason === "reload" ? "reload" : "startup",
    );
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
        : {
            // oxlint-disable-next-line typescript/unbound-method -- the extension UI notify is a bound closure on the context object
            notify: this.extensionUIContext.notify,
          }),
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
    runner.setCoreStatuslineLiveHooks(this.coreStatuslineLiveHooks);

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

      return [...extensionCommands, ...templates];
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
        subscribeQueueUpdates: (listener) => {
          const handler = (event: AgentSessionEvent): void => {
            if (event.type === "queue_update") listener(event);
          };
          this.eventListeners.push(handler);
          return () => {
            const index = this.eventListeners.indexOf(handler);
            if (index !== -1) this.eventListeners.splice(index, 1);
          };
        },
        rewindConversation: async (targetId) => {
          if (this.sessionManager.getEntry(targetId) === undefined) {
            throw new Error(`Entry ${targetId} not found`);
          }
          this.lifecycle.requestConversationRewind(targetId);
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
    const profileToolNames = readProfileToolNames({
      cwd: this.cwd,
      agentDir: this.agentDir,
      projectTrusted: this.settingsManager.isProjectTrusted(),
    });
    const profileToolSet = profileToolNames === undefined ? undefined : new Set(profileToolNames);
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
    // model-intent mode extends every tool-call schema with the intent phrase.
    const mode = this.settingsManager.getWorkingIndicator();
    const definitionRegistry = new Map<string, ToolDefinitionEntry>(
      Array.from(this.baseToolDefinitions.entries())
        .filter(([name]) => isAllowedTool(name))
        .map(([name, definition]) => [
          name,
          {
            definition: applyWorkingIntent(definition, mode),
            sourceInfo: createSyntheticSourceInfo(`<builtin:${name}>`, { source: "builtin" }),
          },
        ]),
    );
    for (const tool of allCustomTools) {
      definitionRegistry.set(tool.definition.name, {
        definition: applyWorkingIntent(tool.definition, mode),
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
    const wrappedTools = wrapRegisteredTools(Array.from(definitionRegistry.values()), runner);
    this.toolRegistry = new Map(wrappedTools.map((tool) => [tool.name, tool]));

    const requestedActiveToolNames = options?.activeToolNames
      ? [...options.activeToolNames]
      : [...previousActiveToolNames];
    const nextActiveToolNames = (profileToolNames ?? requestedActiveToolNames).filter((name) =>
      isAllowedTool(name),
    );

    if (allowedToolNames) {
      for (const toolName of this.toolRegistry.keys()) {
        if (allowedToolNames.has(toolName)) {
          nextActiveToolNames.push(toolName);
        }
      }
    } else if (options?.includeAllExtensionTools) {
      for (const tool of allCustomTools) {
        if (profileToolSet === undefined || profileToolSet.has(tool.definition.name)) {
          nextActiveToolNames.push(tool.definition.name);
        }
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
    nextExtensionRunner.bindProfileIdentity(() => this.profileIdentity);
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
    nextExtensionRunner.setCoreEntryRenderer(
      TELEMETRY_SUMMARY_ENTRY_TYPE,
      localTelemetryEntryRenderer,
    );
    nextExtensionRunner.setCoreLocalTelemetryHooks(
      this.settingsManager.getEnableTelemetry()
        ? createLocalTelemetryHooks({
            agentDir: this.agentDir,
            enabled: () => this.settingsManager.getEnableTelemetry(),
            appendEntry: (customType, data) => nextExtensionRunner.appendEntry(customType, data),
          })
        : undefined,
    );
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
    this.appendContextInstructionChanges([
      ...this.contextInstructionReconciler.takeInitialChanges(),
      ...this.contextInstructionReconciler.reconcileBaseline(
        this.resourceLoaderValue.getAgentsFiles().agentsFiles,
      ),
    ]);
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

  /**
   * Check if an error is retryable (overloaded, rate limit, server errors).
   * Context overflow errors are NOT retryable (handled by compaction instead).
   */
  private isRetryableError(message: AssistantMessage): boolean {
    // Context overflow is handled by compaction, not retry.
    if (isContextOverflow(message, this.model?.contextWindow ?? 0)) return false;
    return isRetryableAssistantError(message);
  }

  private resetFailoverState(): void {
    this.failoverModelIndexValue = 0;
    this.failoverModelKeys.clear();
    const currentModel = this.model;
    if (currentModel !== undefined) {
      this.failoverModelKeys.add(`${currentModel.provider}/${currentModel.id}`);
    }
  }

  private resolveFailoverModel(reference: string): Model<Api> | undefined {
    const separator = reference.indexOf("/");
    if (separator <= 0 || separator === reference.length - 1) return undefined;
    const provider = reference.slice(0, separator).trim();
    const modelId = reference.slice(separator + 1).trim();
    if (provider.length === 0 || modelId.length === 0) return undefined;
    const model = this.modelRuntimeValue.getModel(provider, modelId);
    return model !== undefined && this.modelRuntimeValue.hasConfiguredAuth(model.provider)
      ? model
      : undefined;
  }

  private hasFailoverPath(): boolean {
    const references = this.settingsManager.getRetryFailoverModels();
    for (let index = this.failoverModelIndexValue; index < references.length; index += 1) {
      const reference = references[index];
      if (reference === undefined) continue;
      const model = this.resolveFailoverModel(reference);
      if (model === undefined) continue;
      if (!this.failoverModelKeys.has(`${model.provider}/${model.id}`)) return true;
    }
    return false;
  }

  private removeLastAssistantMessage(): void {
    const messages = this.agent.state.messages;
    const lastMessage = messages[messages.length - 1];
    if (lastMessage?.role === "assistant") {
      this.agent.state.messages = messages.slice(0, -1);
    }
  }

  private async prepareFailover(): Promise<boolean> {
    const settings = this.settingsManager.getRetrySettings();
    if (!settings.enabled) return false;

    const references = this.settingsManager.getRetryFailoverModels();
    while (this.failoverModelIndexValue < references.length) {
      const reference = references[this.failoverModelIndexValue];
      this.failoverModelIndexValue += 1;
      if (reference === undefined) continue;

      const nextModel = this.resolveFailoverModel(reference);
      if (nextModel === undefined) continue;

      const nextKey = `${nextModel.provider}/${nextModel.id}`;
      if (this.failoverModelKeys.has(nextKey)) continue;

      const previousModel = this.model;
      if (previousModel === undefined) return false;

      this.removeLastAssistantMessage();
      const thinkingLevel = this.getThinkingLevelForModelSwitch();
      this.agent.state.model = nextModel;
      this.failoverModelKeys.add(nextKey);
      this.sessionManager.appendModelChange(nextModel.provider, nextModel.id);
      this.setThinkingLevel(thinkingLevel);
      await this.emitModelSelect(nextModel, previousModel, "failover");
      return true;
    }

    return false;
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
    this.removeLastAssistantMessage();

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

      this.sessionManager.appendMessage(bashMessage);
    }

    this.pendingBashMessages = [];
  }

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
    return await this.sessionTreeController.navigateTree(targetId, options, allowActive);
  }

  /**
   * Get all user messages from session for fork selector.
   */
  getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
    return this.sessionTreeController.getUserMessagesForForking();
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

  /** Current session-local interaction mode. */
  get sessionMode(): SessionMode {
    return this.extensionRunnerValue.currentSessionMode();
  }

  /** Advance the fixed Normal -> Plan -> Auto -> Normal session mode cycle. */
  cycleSessionMode(): SessionMode {
    return this.extensionRunnerValue.cycleSessionMode();
  }
}
