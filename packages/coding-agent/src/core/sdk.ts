import { execFile } from "node:child_process";
import {
  Agent,
  type AgentMessage,
  setDefaultStreamFn,
  type ThinkingLevel,
} from "@synthryn/sypi-agent-core";
import {
  clampThinkingLevel,
  type Api,
  type Message,
  type Model,
  streamSimple,
} from "@synthryn/sypi-ai/compat";
import { getAgentDir } from "../config.ts";
import { resolvePath } from "../utils/paths.ts";
import { AgentSession } from "./agent-session.ts";
import {
  createPermissionApprovalHost,
  readPermissionApprovalConfig,
} from "./permission-approval-provider.ts";
import { canAutoApprovePermission } from "./permission-auto-approval.ts";
import { PermissionRulesetStore } from "./permission-ruleset-store.ts";
import { PermissionGuardStore } from "./permission-guard-store.ts";
import { PermissionAuthorityService } from "./permission-authority-service.ts";
import type { CheckpointLifecycleHost } from "./checkpoint-lifecycle.ts";
import { PromptCacheAuditService } from "./prompt-cache-audit.ts";
import { formatNoModelsAvailableMessage } from "./auth-guidance.ts";
import {
  createProfileContextAppendAdmission,
  type ContextAppendAdmission,
} from "./context-append.ts";
import { DEFAULT_THINKING_LEVEL } from "./defaults.ts";
import { clampDefaultThinkingLevel } from "./default-thinking-level.ts";
import type {
  ExtensionRunner,
  LoadExtensionsResult,
  SessionStartEvent,
  ToolDefinition,
} from "./extensions/index.ts";
import type { ProviderAuthHost } from "./extensions/types.ts";
import { convertToLlm } from "./messages.ts";
import { findInitialModel } from "./model-resolver.ts";
import { ModelRuntime } from "./model-runtime.ts";
import { legacyAuthPaths, profileAuthPaths } from "./profile-auth.ts";
import { createProfileContext, type ProfileContext } from "./profile-context.ts";
import { mergeProviderAttributionHeaders } from "./provider-attribution.ts";
import { type ResourceLoader, DefaultResourceLoader } from "./resource-loader.ts";

import { getDefaultSessionDir, getProfileSessionDir, SessionManager } from "./session-manager.ts";
import { SettingsManager } from "./settings-manager.ts";
import {
  createTelemetryRecorder,
  type TelemetryProjection,
  type TelemetryProjector,
} from "./telemetry-projection.ts";
import { time } from "./timings.ts";
import { sanitizeToolPairs } from "./tool-pairs.ts";
import {
  createBashTool,
  createApplyPatchTool,
  createCodingTools,
  createEditTool,
  createFindTool,
  createGrepTool,
  createLsTool,
  createReadOnlyTools,
  createReadTool,
  createWriteTool,
  type SubagentToolAdapter,
  type AskUserToolAdapter,
  withFileMutationQueue,
} from "./tools/index.ts";

// Preserve the pre-0.81 fallback for extensions that construct Agent instances
// or invoke low-level agent loops without supplying streamFn. Agent core remains
// provider-agnostic and does not import sypi-ai/compat itself.
setDefaultStreamFn(streamSimple);

function checkpointExitCode(error: unknown): number {
  if (typeof error !== "object" || error === null || !("code" in error)) return 1;
  const code = error.code;
  return typeof code === "number" ? code : 1;
}

function createCheckpointHost(): CheckpointLifecycleHost {
  return {
    run: async (command, args) =>
      await new Promise((resolve) => {
        execFile(command, args, { encoding: "utf8" }, (error, stdout, stderr) => {
          resolve({ stdout, stderr, code: error === null ? 0 : checkpointExitCode(error) });
        });
      }),
    config: () => ({ listLimit: 20, execOutputClamp: 500 }),
  };
}

export interface CreateAgentSessionOptions {
  /** Working directory for project-local discovery. Default: process.cwd() */
  cwd?: string;
  /** Global config directory. Default: ~/.sypi */
  agentDir?: string;

  /** Canonical model/auth runtime. Defaults to the effective profile's auth and models paths. */
  modelRuntime?: ModelRuntime;
  /** Explicit credential file for a caller-owned runtime. */
  authPath?: string;
  /** Explicit model configuration file for a caller-owned runtime. Null keeps models in memory. */
  modelsPath?: string | null;
  /** Use pre-profile global auth paths while an explicit migration is in progress. */
  useLegacyAuthPaths?: boolean;
  /** Use the pre-profile global session directory while an explicit migration is in progress. */
  useLegacySessionPaths?: boolean;
  /** Runtime-owned immutable profile snapshot; used to keep services and child identity aligned. */
  profileContext?: ProfileContext;
  /** Host-owned provider authentication exposed to optional packages without credentials. */
  providerAuth?: ProviderAuthHost;

  /** Model to use. Default: from settings, else first available */
  model?: Model<Api>;
  /** Thinking level. Default: from settings, else 'medium' (clamped to model capabilities) */
  thinkingLevel?: ThinkingLevel;

  /**
   * Optional default tool suppression mode when no explicit allowlist is provided.
   *
   * - "all": start with no tools enabled
   * - "builtin": disable the default built-in tools (read, bash, edit, write)
   *   but keep extension/custom tools enabled
   */
  noTools?: "all" | "builtin";
  /**
   * Optional allowlist of tool names.
   *
   * When omitted, pi enables the default built-in tools (read, bash, edit, write)
   * and leaves extension/custom tools enabled unless `noTools` changes that default.
   * When provided, only the listed tool names are enabled.
   */
  tools?: string[];
  /** Optional denylist of tool names to disable. Applies after `tools` when both are provided. */
  excludeTools?: string[];
  /** Custom tools to register (in addition to built-in tools). */
  customTools?: ToolDefinition[];
  /** Package-owned executor for `agent`, usable without the subagent extension. */
  subagentToolAdapter?: SubagentToolAdapter;
  /** Package-owned overlay adapter for `ask_user`, usable without the ask extension. */
  askUserToolAdapter?: AskUserToolAdapter;

  /** Resource loader. When omitted, DefaultResourceLoader is used. */
  resourceLoader?: ResourceLoader;

  /** Session manager. Default: SessionManager.create(cwd) */
  sessionManager?: SessionManager;

  /** Settings manager. Default: SettingsManager.create(cwd, agentDir) */
  settingsManager?: SettingsManager;
  /** Session start event metadata for extension runtime startup. */
  sessionStartEvent?: SessionStartEvent;
  /** Optional host admission policy for metadata-bearing context additions. */
  contextAppendAdmission?: ContextAppendAdmission;
  /** Optional transport-neutral telemetry capture, gated by the live analytics consent setting. */
  telemetry?: {
    readonly projector: TelemetryProjector;
    readonly capture: (projection: TelemetryProjection) => void;
  };
  /** Optional host replacement for automatic checkpoint process and state access. */
  checkpointHost?: CheckpointLifecycleHost;
}

/** Result from createAgentSession */
export interface CreateAgentSessionResult {
  /** The created session */
  session: AgentSession;
  /** Extensions result (for UI context setup in interactive mode) */
  extensionsResult: LoadExtensionsResult;
  /** Warning if session was restored with a different model than saved */
  modelFallbackMessage?: string;
}

// Re-exports

export * from "./agent-session-runtime.ts";
export type {
  ContextAppendAdmission,
  ContextAppendCandidate,
  ContextAppendKind,
  ContextAppendReserveResult,
} from "./context-append.ts";
export type {
  ExtensionAPI,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionFactory,
  InlineExtension,
  SlashCommandInfo,
  SlashCommandSource,
  ToolDefinition,
} from "./extensions/index.ts";
export type { PromptTemplate } from "./prompt-templates.ts";
export type { Skill } from "./skills.ts";
export type { Tool } from "./tools/index.ts";

export {
  withFileMutationQueue,
  // Tool factories (for custom cwd)
  createCodingTools,
  createReadOnlyTools,
  createReadTool,
  createBashTool,
  createApplyPatchTool,
  createEditTool,
  createWriteTool,
  createGrepTool,
  createFindTool,
  createLsTool,
};

// Helper Functions

function getDefaultAgentDir(): string {
  return getAgentDir();
}

/**
 * Create an AgentSession with the specified options.
 *
 * @example
 * ```typescript
 * // Minimal - uses defaults
 * const { session } = await createAgentSession();
 *
 * // With explicit model
 * import { getModel } from '@synthryn/sypi-ai';
 * const { session } = await createAgentSession({
 *   model: getModel('anthropic', 'claude-opus-4-5'),
 *   thinkingLevel: 'high',
 * });
 *
 * // Continue previous session
 * const { session, modelFallbackMessage } = await createAgentSession({
 *   continueSession: true,
 * });
 *
 * // Full control
 * const loader = new DefaultResourceLoader({
 *   cwd: process.cwd(),
 *   agentDir: getAgentDir(),
 *   settingsManager: SettingsManager.create(),
 * });
 * await loader.reload();
 * const { session } = await createAgentSession({
 *   model: myModel,
 *   tools: ["read", "bash"],
 *   resourceLoader: loader,
 *   sessionManager: SessionManager.inMemory(),
 *  });
 *  ```
 */
export async function createAgentSession(
  options: CreateAgentSessionOptions = {},
): Promise<CreateAgentSessionResult> {
  const cwd = resolvePath(options.cwd ?? options.sessionManager?.getCwd() ?? process.cwd());
  const agentDir = options.agentDir ? resolvePath(options.agentDir) : getDefaultAgentDir();
  let resourceLoader = options.resourceLoader;
  const settingsManager = options.settingsManager ?? SettingsManager.create(cwd, agentDir);
  const profileContext =
    options.profileContext ??
    createProfileContext({
      cwd,
      agentDir,
      projectTrusted: settingsManager.isProjectTrusted(),
      runtimeGeneration: 0,
    });
  const defaultAuthPaths = options.useLegacyAuthPaths
    ? legacyAuthPaths(agentDir)
    : profileAuthPaths(agentDir, profileContext.profileName);
  const modelRuntime =
    options.modelRuntime ??
    (await ModelRuntime.create({
      authPath: options.authPath ?? defaultAuthPaths.authPath,
      modelsPath:
        options.modelsPath === undefined ? defaultAuthPaths.modelsPath : options.modelsPath,
    }));
  const sessionManager =
    options.sessionManager ??
    SessionManager.create(
      cwd,
      options.useLegacySessionPaths
        ? getDefaultSessionDir(cwd, agentDir)
        : getProfileSessionDir(cwd, profileContext.profileName, agentDir),
    );

  if (!resourceLoader) {
    resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager });
    await resourceLoader.reload();
    time("resourceLoader.reload");
  }

  // Check if session has existing data to restore
  const existingSession = sessionManager.buildSessionContext();
  const hasExistingSession = existingSession.messages.length > 0;
  const hasThinkingEntry = sessionManager
    .getBranch()
    .some((entry) => entry.type === "thinking_level_change");

  let model = options.model;
  let modelFallbackMessage: string | undefined;

  // If session has data, try to restore model from it
  if (!model && hasExistingSession && existingSession.model) {
    const restoredModel = modelRuntime.getModel(
      existingSession.model.provider,
      existingSession.model.modelId,
    );
    if (restoredModel && modelRuntime.hasConfiguredAuth(restoredModel.provider)) {
      model = restoredModel;
    }
    if (!model) {
      modelFallbackMessage = `Could not restore model ${existingSession.model.provider}/${existingSession.model.modelId}`;
    }
  }

  // If still no model, use findInitialModel (checks settings default, then provider defaults)
  if (!model) {
    const defaultProvider = settingsManager.getDefaultProvider();
    const defaultModelId = settingsManager.getDefaultModel();
    const defaultThinkingLevel = settingsManager.getDefaultThinkingLevel();
    const result = await findInitialModel({
      ...(defaultProvider === undefined ? {} : { defaultProvider }),
      ...(defaultModelId === undefined ? {} : { defaultModelId }),
      ...(defaultThinkingLevel === undefined ? {} : { defaultThinkingLevel }),
      modelRuntime,
    });
    model = result.model;
    if (!model) {
      modelFallbackMessage = formatNoModelsAvailableMessage();
    } else if (modelFallbackMessage) {
      modelFallbackMessage += `. Using ${model.provider}/${model.id}`;
    }
  }

  let thinkingLevel = options.thinkingLevel;

  // If session has data, restore thinking level from it
  if (thinkingLevel === undefined && hasExistingSession) {
    thinkingLevel = hasThinkingEntry
      ? (existingSession.thinkingLevel as ThinkingLevel)
      : (settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL);
  }

  // Fall back to settings default
  if (thinkingLevel === undefined) {
    thinkingLevel = settingsManager.getDefaultThinkingLevel() ?? DEFAULT_THINKING_LEVEL;
  }

  // Clamp to model capabilities
  if (!model) {
    thinkingLevel = "off";
  } else {
    // An explicit request (CLI --thinking, a ":<level>" model suffix, or a
    // stored/profile effort) may clamp up to the nearest supported level;
    // a defaulted level never may, keeping DEFAULT_THINKING_LEVEL authoritative.
    thinkingLevel =
      options.thinkingLevel === undefined
        ? clampDefaultThinkingLevel(model, thinkingLevel)
        : (clampThinkingLevel(model, thinkingLevel) as ThinkingLevel);
  }

  const defaultActiveToolNames: string[] = ["read", "bash", "edit", "write"];
  if (options.subagentToolAdapter !== undefined) defaultActiveToolNames.push("agent");
  if (options.askUserToolAdapter !== undefined) defaultActiveToolNames.push("ask_user");
  const allowedToolNames = options.tools ?? (options.noTools === "all" ? [] : undefined);
  const excludedToolNames = options.excludeTools;
  const excludedToolNameSet = excludedToolNames ? new Set(excludedToolNames) : undefined;
  const thinkingBudgets = settingsManager.getThinkingBudgets();
  const initialActiveToolNames: string[] = (
    options.tools ? [...options.tools] : options.noTools ? [] : defaultActiveToolNames
  ).filter((name) => !excludedToolNameSet?.has(name));

  let agent: Agent;
  let session: AgentSession | undefined;
  const promptCacheAudit = new PromptCacheAuditService();

  // Create convertToLlm wrapper that filters images if blockImages is enabled (defense-in-depth)
  const convertToLlmWithBlockImages = (messages: AgentMessage[]): Message[] => {
    const converted = convertToLlm(messages);
    // Check setting dynamically so mid-session changes take effect
    if (!settingsManager.getBlockImages()) {
      return converted;
    }
    // Filter out ImageContent from all messages, replacing with text placeholder
    return converted.map((msg) => {
      if (msg.role === "user" || msg.role === "toolResult") {
        const content = msg.content;
        if (Array.isArray(content)) {
          const hasImages = content.some((c) => c.type === "image");
          if (hasImages) {
            const filteredContent = content
              .map((c) =>
                c.type === "image"
                  ? { type: "text" as const, text: "Image reading is disabled." }
                  : c,
              )
              .filter(
                (c, i, arr) =>
                  // Dedupe consecutive "Image reading is disabled." texts
                  !(
                    c.type === "text" &&
                    c.text === "Image reading is disabled." &&
                    i > 0 &&
                    arr[i - 1]?.type === "text" &&
                    arr[i - 1]?.text === "Image reading is disabled."
                  ),
              );
            return { ...msg, content: filteredContent };
          }
        }
      }
      return msg;
    });
  };

  const extensionRunnerRef: { current?: ExtensionRunner } = {};

  agent = new Agent({
    initialState: {
      systemPrompt: "",
      ...(model === undefined ? {} : { model }),
      thinkingLevel,
      tools: [],
    },
    convertToLlm: convertToLlmWithBlockImages,
    streamFn: async (streamModel, context, streamOptions) => {
      session?.captureLiveSideRequestPrefix(streamModel, context, {
        sessionId: streamOptions?.sessionId,
        cacheRetention: streamOptions?.cacheRetention,
        transport: streamOptions?.transport,
      });
      const providerRetrySettings = settingsManager.getProviderRetrySettings();
      const httpIdleTimeoutMs = settingsManager.getHttpIdleTimeoutMs();
      // SDKs treat timeout=0 as 0ms (immediate timeout), not "no timeout".
      // Use max int32 to effectively disable the timeout.
      const effectiveTimeoutMs = httpIdleTimeoutMs === 0 ? 2147483647 : httpIdleTimeoutMs;
      const timeoutMs =
        streamOptions?.timeoutMs ?? providerRetrySettings.timeoutMs ?? effectiveTimeoutMs;
      const websocketConnectTimeoutMs =
        streamOptions?.websocketConnectTimeoutMs ?? settingsManager.getWebSocketConnectTimeoutMs();
      const headerRunner = extensionRunnerRef.current;
      const maxRetries = streamOptions?.maxRetries ?? providerRetrySettings.maxRetries;
      return modelRuntime.streamSimple(streamModel, context, {
        ...streamOptions,
        timeoutMs,
        ...(websocketConnectTimeoutMs === undefined ? {} : { websocketConnectTimeoutMs }),
        ...(maxRetries === undefined ? {} : { maxRetries }),
        maxRetryDelayMs: streamOptions?.maxRetryDelayMs ?? providerRetrySettings.maxRetryDelayMs,
        transformHeaders: async (requestHeaders) => {
          const headers = mergeProviderAttributionHeaders(
            streamModel,
            settingsManager,
            streamOptions?.sessionId,
            requestHeaders,
          );
          return headerRunner?.hasHandlers("before_provider_headers")
            ? headerRunner.emitBeforeProviderHeaders(headers ?? {})
            : (headers ?? {});
        },
      });
    },
    onPayload: async (payload, _model) => {
      const runner = extensionRunnerRef.current;
      if (!runner?.hasHandlers("before_provider_request")) {
        return payload;
      }
      return runner.emitBeforeProviderRequest(payload);
    },
    onResponse: async (response, _model) => {
      const runner = extensionRunnerRef.current;
      if (!runner?.hasHandlers("after_provider_response")) {
        return;
      }
      await runner.emit({
        type: "after_provider_response",
        status: response.status,
        headers: response.headers,
      });
    },
    sessionId: sessionManager.getSessionId(),
    transformContext: async (messages) => {
      const auditTurn = promptCacheAudit.beginTurn();
      const runner = extensionRunnerRef.current;
      const extensionTransformed = runner
        ? await runner.emitContext(messages)
        : sanitizeToolPairs(messages);
      const transformed = session
        ? await session.applyContextTurnPolicy(extensionTransformed)
        : extensionTransformed;
      const audit = promptCacheAudit.audit(
        {
          systemPrompt: agent.state.systemPrompt,
          tools: agent.state.tools,
          messages: transformed,
        },
        auditTurn,
      );
      if (audit.published) session?.publishPromptCacheAudit(audit.summary, audit.notify);
      session?.captureContextRuntimeSnapshot(transformed, audit.summary);
      return transformed;
    },
    steeringMode: settingsManager.getSteeringMode(),
    followUpMode: settingsManager.getFollowUpMode(),
    transport: settingsManager.getTransport(),
    ...(thinkingBudgets === undefined ? {} : { thinkingBudgets }),
    maxRetryDelayMs: settingsManager.getProviderRetrySettings().maxRetryDelayMs,
  });

  // Restore messages if session has existing data
  if (hasExistingSession) {
    agent.state.messages = existingSession.messages;
    if (!hasThinkingEntry) {
      sessionManager.appendThinkingLevelChange(thinkingLevel);
    }
  } else {
    // Save initial model and thinking level for new sessions so they can be restored on resume
    if (model) {
      sessionManager.appendModelChange(model.provider, model.id);
    }
    sessionManager.appendThinkingLevelChange(thinkingLevel);
  }

  // The profile name is trust-aware at session construction, so a project pin
  // cannot redirect policy state until that project is trusted.
  const permissionProfile = {
    agentDir,
    profile: profileContext.profileName,
  };
  const permissionRulesetStore = new PermissionRulesetStore({ profile: permissionProfile });
  // The service owns the taint state the approval fast path has to see, and it
  // needs the host to exist first; the closure only runs once both are built.
  let permissionAuthorityService: PermissionAuthorityService | undefined;
  const permissionApprovalHost = createPermissionApprovalHost({
    cwd,
    agentDir,
    isProjectTrusted: () => settingsManager.isProjectTrusted(),
    autoApprove: (operation) =>
      canAutoApprovePermission(
        readPermissionApprovalConfig({
          cwd,
          agentDir,
          projectTrusted: settingsManager.isProjectTrusted(),
        }),
        operation.query,
        operation.commands,
        operation.cwd,
        permissionAuthorityService?.quarantineState() ?? { tainted: true },
      ),
    remember: async (operation) => {
      permissionRulesetStore.append(operation.ruleset, operation.rule);
      return true;
    },
  });
  permissionAuthorityService = new PermissionAuthorityService({
    approvalHost: permissionApprovalHost,
    rulesets: permissionRulesetStore,
    guards: new PermissionGuardStore({ profile: permissionProfile }),
    agentDir,
    learnedStore: { profile: permissionProfile },
  });
  const contextAppendAdmission =
    options.contextAppendAdmission ??
    createProfileContextAppendAdmission({
      cwd,
      agentDir,
      projectTrusted: settingsManager.isProjectTrusted(),
    });
  session = new AgentSession({
    agent,
    sessionManager,
    settingsManager,
    cwd,
    agentDir,
    permissionApprovalHost,
    permissionAuthorityService,
    checkpointHost: options.checkpointHost ?? createCheckpointHost(),
    resourceLoader,
    ...(options.customTools === undefined ? {} : { customTools: options.customTools }),
    ...(options.subagentToolAdapter === undefined
      ? {}
      : { subagentToolAdapter: options.subagentToolAdapter }),
    ...(options.askUserToolAdapter === undefined
      ? {}
      : { askUserToolAdapter: options.askUserToolAdapter }),
    modelRuntime,
    ...(options.providerAuth === undefined ? {} : { providerAuth: options.providerAuth }),
    contextAppendAdmission,
    profileContext,
    initialActiveToolNames,
    ...(allowedToolNames === undefined ? {} : { allowedToolNames }),
    ...(excludedToolNames === undefined ? {} : { excludedToolNames }),
    extensionRunnerRef,
    ...(options.sessionStartEvent === undefined
      ? {}
      : { sessionStartEvent: options.sessionStartEvent }),
  });
  session.extensionRunner.bindContextAppendAdmission(contextAppendAdmission);
  if (options.telemetry) {
    session.extensionRunner.bindTelemetryRecorder(
      createTelemetryRecorder({
        consent: () => settingsManager.getEnableAnalytics(),
        projector: options.telemetry.projector,
        capture: options.telemetry.capture,
      }),
    );
  }
  const extensionsResult = resourceLoader.getExtensions();

  return {
    session,
    extensionsResult,
    ...(modelFallbackMessage === undefined ? {} : { modelFallbackMessage }),
  };
}
