/**
 * Extension runner - executes extensions and manages their lifecycle.
 */

import type { AgentMessage } from "@synthryn/sypi-agent-core";
import type { Api, ImageContent, Model, Provider, ProviderHeaders } from "@synthryn/sypi-ai";
import type { KeyId } from "@synthryn/sypi-tui";
import { getAgentDir } from "../../config.ts";
import { defaultSafeHttpIO, safeHttpGet } from "../safe-http.ts";
import { type Theme, theme } from "../../modes/interactive/theme/theme.ts";
import type { ContextRuntimeSnapshot } from "../context-runtime-snapshot.ts";
import type { ProfileIdentity } from "../profile-context.ts";
import type { ResourceDiagnostic } from "../diagnostics.ts";
import {
  type ContextAppendAdmission,
  ContextAppendCoordinator,
  type ContextAppendReservation,
} from "../context-append.ts";
import type { KeybindingsConfig } from "../keybindings.ts";
import type { ModelRegistry } from "../model-registry.ts";
import type { RequirementDisclosure } from "../package-manager.ts";
import { buildExtensionSummaries, type ExtensionSummary } from "./extension-summary.ts";
import {
  projectCheapQueryRequest,
  projectCheapQueryResult,
  projectOAuthHost,
  projectProviderAuthRequest,
  projectProviderAuthResult,
} from "./host-projection.ts";
import {
  applyCommandRules,
  createScopedSettingsReader,
  createScopedSettingsUpdater,
  readCommandRules,
  resolveProfileName,
} from "../profile.ts";
import {
  isUserHookEvent,
  readUserHooks,
  UserHookDispatcher,
  type UserHookEvent,
} from "../user-hooks.ts";
import type { SessionManager } from "../session-manager.ts";
import type { SessionMode } from "../session-mode.ts";
import type { BuildSystemPromptOptions } from "../system-prompt.ts";
import type { TelemetryRecorder } from "../telemetry-projection.ts";
import {
  runWithToolAuthority,
  type AuthorityDecision,
  type AuthorityRequest,
} from "../tool-authority.ts";
import type { AuthorityCeiling } from "../tool-authority-ceiling.ts";
import type { QuarantineState } from "../permission-quarantine.ts";
import type {
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  BeforeProviderHeadersEvent,
  BeforeProviderRequestEvent,
  CheapQueryHost,
  CompactOptions,
  ContextEvent,
  ContextUsage,
  EntryRenderer,
  Extension,
  ExtensionActions,
  ExtensionCommandContext,
  ExtensionCommandContextActions,
  ExtensionContext,
  ExtensionContextActions,
  ExtensionError,
  ExtensionEvent,
  ExtensionFlag,
  ExtensionMode,
  ExtensionOAuthHost,
  ExtensionRuntime,
  SettingsRouteRegistration,
  ExtensionShortcut,
  ExtensionUIContext,
  InputEvent,
  InputEventResult,
  InputSource,
  LoadExtensionsResult,
  MessageEndEvent,
  MessageRenderer,
  ProjectTrustContext,
  ProjectTrustEvent,
  ProjectTrustEventResult,
  ProviderAuthHost,
  ProviderConfig,
  RegisteredCommand,
  RegisteredTool,
  ReplacedSessionContext,
  ResolvedCommand,
  ResourcesDiscoverEvent,
  SettingsRowRegistration,
  SessionBeforeCompactResult,
  SessionBeforeForkResult,
  SessionBeforeSwitchResult,
  SessionBeforeTreeResult,
  SessionShutdownEvent,
  ToolCallEvent,
  ToolCallEventResult,
  ToolResultEvent,
  ToolResultEventResult,
  UserBashEvent,
  UserBashEventResult,
} from "./types.ts";
import { STALE_EXTENSION_CONTEXT_MESSAGE } from "./runtime-types.ts";
import type {
  SettingsContribution,
  SettingsContentComponent,
  SettingsContentHost,
  SettingsTabContribution,
} from "../tui/settings-contributions.ts";
import type { StatuslineLiveHooks } from "../statusline-live-hooks.ts";
import type { LocalTelemetryLiveHooks } from "../local-telemetry.ts";
import { CoreStatuslineHooks } from "./core-statusline-hooks.ts";
import { CoreLocalTelemetryHooks } from "./core-local-telemetry-hooks.ts";
import { ExtensionEventDispatcher } from "./runner-events.ts";
import { ExtensionRegistrationBindings } from "./runner-registrations.ts";
import { createGuardedSettingsContent } from "./settings-content.ts";

type ExtensionErrorInput = Omit<ExtensionError, "stack"> & { stack?: string | undefined };

interface InternalSettingsRoute extends SettingsRouteRegistration {
  readonly content?: (
    ctx: ExtensionCommandContext,
    host: SettingsContentHost,
  ) => SettingsContentComponent;
}

/** Content-free authority state for diagnostics owned by the active session. */
export interface ToolAuthoritySnapshot {
  readonly posture: string;
  readonly bypass: boolean;
  readonly ceiling: AuthorityCeiling;
  readonly permissionAuthority: boolean;
  readonly quarantine: QuarantineState;
}

function normalizeExtensionError(error: ExtensionErrorInput): ExtensionError {
  const { stack, ...rest } = error;
  return stack === undefined ? rest : { ...rest, stack };
}

// Extension shortcuts compete with canonical keybinding ids from keybindings.json.
// Only editor-global shortcuts are reserved here. Picker-specific bindings are not.
const RESERVED_KEYBINDINGS_FOR_EXTENSION_CONFLICTS = [
  "app.interrupt",
  "app.clear",
  "app.exit",
  "app.suspend",
  "app.thinking.cycle",
  "app.model.cycleForward",
  "app.model.cycleBackward",
  "app.model.select",
  "app.tools.expand",
  "app.thinking.toggle",
  "app.editor.external",
  "app.message.copy",
  "app.message.followUp",
  "app.message.dequeue",
  "app.message.discardQueued",
  "tui.input.submit",
  "tui.select.confirm",
  "tui.select.cancel",
  "tui.input.copy",
  "tui.editor.deleteToLineEnd",
] as const;

type BuiltInKeyBindings = Partial<Record<KeyId, { keybinding: string; restrictOverride: boolean }>>;

const buildBuiltinKeybindings = (resolvedKeybindings: KeybindingsConfig): BuiltInKeyBindings => {
  const builtinKeybindings = {} as BuiltInKeyBindings;
  for (const [keybinding, keys] of Object.entries(resolvedKeybindings)) {
    if (keys === undefined) continue;
    const keyList = Array.isArray(keys) ? keys : [keys];
    const restrictOverride = (
      RESERVED_KEYBINDINGS_FOR_EXTENSION_CONFLICTS as readonly string[]
    ).includes(keybinding);
    for (const key of keyList) {
      const normalizedKey = key.toLowerCase() as KeyId;
      // If multiple actions bind the same key, the reserved action wins so extensions
      // remain blocked by reserved shortcuts regardless of iteration order.
      const existing = builtinKeybindings[normalizedKey];
      if (existing?.restrictOverride && !restrictOverride) continue;
      builtinKeybindings[normalizedKey] = {
        keybinding,
        restrictOverride,
      };
    }
  }
  return builtinKeybindings;
};

/** Combined result from all before_agent_start handlers */
interface BeforeAgentStartCombinedResult {
  messages?: NonNullable<BeforeAgentStartEventResult["message"]>[];
  systemPrompt?: string;
}

/**
 * Events handled by the generic emit() method.
 * Events with dedicated emitXxx() methods are excluded for stronger type safety.
 */
export type RunnerEmitEvent = Exclude<
  ExtensionEvent,
  | ToolCallEvent
  | ProjectTrustEvent
  | ToolResultEvent
  | UserBashEvent
  | ContextEvent
  | BeforeProviderRequestEvent
  | BeforeProviderHeadersEvent
  | BeforeAgentStartEvent
  | MessageEndEvent
  | ResourcesDiscoverEvent
  | InputEvent
>;

type SessionBeforeEvent = Extract<
  RunnerEmitEvent,
  {
    type:
      | "session_before_switch"
      | "session_before_fork"
      | "session_before_compact"
      | "session_before_tree";
  }
>;

type SessionBeforeEventResult =
  | SessionBeforeSwitchResult
  | SessionBeforeForkResult
  | SessionBeforeCompactResult
  | SessionBeforeTreeResult;

type RunnerEmitResult<TEvent extends RunnerEmitEvent> = TEvent extends {
  type: "session_before_switch";
}
  ? SessionBeforeSwitchResult | undefined
  : TEvent extends { type: "session_before_fork" }
    ? SessionBeforeForkResult | undefined
    : TEvent extends { type: "session_before_compact" }
      ? SessionBeforeCompactResult | undefined
      : TEvent extends { type: "session_before_tree" }
        ? SessionBeforeTreeResult | undefined
        : undefined;

export type ExtensionErrorListener = (error: ExtensionError) => void;

export type NewSessionHandler = (options?: {
  parentSession?: string;
  setup?: (sessionManager: SessionManager) => Promise<void>;
  withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
}) => Promise<{ cancelled: boolean }>;

export type ForkHandler = (
  entryId: string,
  options?: {
    position?: "before" | "at";
    withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
  },
) => Promise<{ cancelled: boolean }>;

export type NavigateTreeHandler = (
  targetId: string,
  options?: {
    summarize?: boolean;
    customInstructions?: string;
    replaceInstructions?: boolean;
    label?: string;
  },
) => Promise<{ cancelled: boolean }>;

export type SwitchSessionHandler = (
  sessionPath: string,
  options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
) => Promise<{ cancelled: boolean }>;

export type ChangeDirectoryHandler = (
  cwd: string,
  options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
) => Promise<void>;

export type ReloadHandler = () => Promise<void>;

export type ShutdownHandler = () => void;

export type { ExtensionSummary };

/**
 * Helper function to emit session_shutdown event to extensions.
 * Returns true if the event was emitted, false if there were no handlers.
 */
export async function emitSessionShutdownEvent(
  extensionRunner: ExtensionRunner,
  event: SessionShutdownEvent,
): Promise<boolean> {
  if (extensionRunner.hasHandlers("session_shutdown")) {
    await extensionRunner.emit(event);
    return true;
  }
  return false;
}

export async function emitProjectTrustEvent(
  extensionsResult: LoadExtensionsResult,
  event: ProjectTrustEvent,
  ctx: ProjectTrustContext,
): Promise<{ result?: ProjectTrustEventResult; errors: ExtensionError[] }> {
  const errors: ExtensionError[] = [];
  for (const ext of extensionsResult.extensions) {
    // A single extension may register multiple handlers for the same event.
    // The first project_trust handler that returns yes/no wins; undecided falls through.
    const handlers = ext.handlers.get("project_trust");
    if (!handlers || handlers.length === 0) continue;

    for (const handler of handlers) {
      try {
        const handlerResult = (await runWithToolAuthority(
          extensionsResult.runtime.toolAuthority,
          () => handler(event, ctx),
        )) as ProjectTrustEventResult;
        if (handlerResult.trusted === "undecided") {
          continue;
        }
        return { result: handlerResult, errors };
      } catch (error) {
        errors.push(
          normalizeExtensionError({
            extensionPath: ext.path,
            event: event.type,
            error: error instanceof Error ? error.message : String(error),
            stack: error instanceof Error ? error.stack : undefined,
          }),
        );
      }
    }
  }
  return { errors };
}

const noOpUIContext: ExtensionUIContext = {
  select: async () => undefined,
  confirm: async () => false,
  input: async () => undefined,
  notify: () => {},
  onTerminalInput: () => () => {},
  setStatus: () => {},
  setWorkingMessage: () => {},
  setWorkingVisible: () => {},
  setWorkingIndicator: () => {},
  setHiddenThinkingLabel: () => {},
  setWidget: () => {},
  setFooter: () => {},
  setHeader: () => {},
  setTitle: () => {},
  custom: async () => undefined as never,
  runBoard: async (options) => ({ route: "headless", value: await options.headless() }),
  readUsageSnapshot: async () => ({
    providers: [],
    warnAt: 75,
    criticalAt: 90,
    freshnessMs: 600_000,
  }),
  pasteToEditor: () => {},
  setEditorText: () => {},
  getEditorText: () => "",
  editor: async () => undefined,
  addAutocompleteProvider: () => {},
  setEditorComponent: () => {},
  getEditorComponent: () => undefined,
  get theme() {
    return theme;
  },
  getAllThemes: () => [],
  getTheme: () => undefined,
  setTheme: (_theme: string | Theme) => ({ success: false, error: "UI not available" }),
  getToolsExpanded: () => false,
  setToolsExpanded: () => {},
};

const unavailableProviderAuthHost: ProviderAuthHost = () =>
  Promise.reject(new Error("provider-auth: unavailable in this runtime"));

const unavailableOAuthHost: ExtensionOAuthHost = {
  credentials: {
    get: () => Promise.reject(new Error("extension-oauth: unavailable in this runtime")),
    set: () => Promise.reject(new Error("extension-oauth: unavailable in this runtime")),
    delete: () => Promise.reject(new Error("extension-oauth: unavailable in this runtime")),
  },
  authorizeDevice: () => Promise.reject(new Error("extension-oauth: unavailable in this runtime")),
  authorizeCode: () => Promise.reject(new Error("extension-oauth: unavailable in this runtime")),
  refreshCode: () => Promise.reject(new Error("extension-oauth: unavailable in this runtime")),
};

const unavailableCheapQueryHost: CheapQueryHost = async () => ({
  status: "unavailable",
  reason: "disabled",
});

function retainContextAppends(
  reservations: readonly ContextAppendReservation[],
  messages: readonly AgentMessage[],
): ContextAppendReservation[] {
  let retained = [...reservations];
  while (true) {
    const combined = [...retained.map((reservation) => reservation.candidate.content), ...messages];
    const toolCalls = new Set<string>();
    const toolResults = new Set<string>();
    for (const message of combined) {
      if (message.role === "assistant") {
        for (const part of message.content) {
          if (part.type === "toolCall") toolCalls.add(part.id);
        }
      } else if (message.role === "toolResult") {
        toolResults.add(message.toolCallId);
      }
    }

    const next = retained.filter(({ candidate }) => {
      const message = candidate.content;
      if (message.role === "toolResult") return toolCalls.has(message.toolCallId);
      if (message.role !== "assistant") return true;
      if (message.content.length === 0) return false;
      return message.content.every((part) => part.type !== "toolCall" || toolResults.has(part.id));
    });
    if (next.length === retained.length) return retained;
    retained = next;
  }
}

export class ExtensionRunner {
  private readonly coreStatuslineHooks = new CoreStatuslineHooks((eventType, error) => {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    this.emitError({ extensionPath: "core-statusline", event: eventType, error: message, stack });
  });
  private readonly coreLocalTelemetryHooks = new CoreLocalTelemetryHooks((eventType, error) => {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    this.emitError({ extensionPath: "core-telemetry", event: eventType, error: message, stack });
  });
  private readonly coreEntryRenderers = new Map<string, EntryRenderer>();
  private extensions: Extension[];
  private runtime: ExtensionRuntime;
  private uiContext: ExtensionUIContext;
  private mode: ExtensionMode = "print";
  private cwd: string;
  private readonly agentDir: string;
  private sessionManager: SessionManager;
  private modelRegistry: ModelRegistry;
  private errorListeners: Set<ExtensionErrorListener> = new Set();
  private getModel: () => Model<Api> | undefined = () => undefined;
  private isIdleFn: () => boolean = () => true;
  private isProjectTrustedFn: () => boolean = () => false;
  private profileIdentityFn: () => ProfileIdentity | undefined = () => undefined;
  private getSignalFn: () => AbortSignal | undefined = () => undefined;
  private waitForIdleFn: () => Promise<void> = async () => {};
  private promptFn: (
    text: string,
    options?: {
      deliverAs?: "steer" | "followUp";
      images?: ImageContent[];
    },
  ) => Promise<void> = async () => {};
  private abortFn: () => void = () => {};
  private hasPendingMessagesFn: () => boolean = () => false;
  private subscribeQueueUpdatesFn: NonNullable<ExtensionContextActions["subscribeQueueUpdates"]> =
    () => () => {};
  private rewindConversationHandler: (targetId: string) => Promise<{ cancelled: boolean }> =
    async () => ({
      cancelled: false,
    });
  private getContextUsageFn: () => ContextUsage | undefined = () => undefined;
  private compactFn: (options?: CompactOptions) => void = () => {};
  private getSystemPromptFn: () => string = () => "";
  private getContextRuntimeSnapshotFn: () => ContextRuntimeSnapshot | undefined = () => undefined;
  private getSystemPromptOptionsFn: () => BuildSystemPromptOptions = () => ({ cwd: this.cwd });
  private providerAuthHost: ProviderAuthHost = unavailableProviderAuthHost;
  private oauthHost: ExtensionOAuthHost = unavailableOAuthHost;
  private cheapQueryHost: CheapQueryHost = unavailableCheapQueryHost;
  private contextAppendCoordinator = new ContextAppendCoordinator();
  private telemetryRecorder: TelemetryRecorder | undefined;
  private newSessionHandler: NewSessionHandler = async () => ({ cancelled: false });
  private forkHandler: ForkHandler = async () => ({ cancelled: false });
  private navigateTreeHandler: NavigateTreeHandler = async () => ({ cancelled: false });
  private switchSessionHandler: SwitchSessionHandler = async () => ({ cancelled: false });
  private changeDirectoryHandler: ChangeDirectoryHandler = async () => {};
  private reloadHandler: ReloadHandler = async () => {};
  private materializeOptionalPackageHandler: (receipt: RequirementDisclosure) => Promise<void> =
    async () => {};
  private shutdownHandler: ShutdownHandler = () => {};
  private shortcutDiagnostics: ResourceDiagnostic[] = [];
  private staleMessage: string | undefined;
  private generation = 0;
  private readonly registrationBindings: ExtensionRegistrationBindings;
  private readonly userHooks: UserHookDispatcher;
  private readonly eventDispatcher: ExtensionEventDispatcher;

  constructor(
    extensions: Extension[],
    runtime: ExtensionRuntime,
    cwd: string,
    sessionManager: SessionManager,
    modelRegistry: ModelRegistry,
    agentDir: string = getAgentDir(),
  ) {
    this.extensions = extensions;
    this.runtime = runtime;
    this.uiContext = noOpUIContext;
    this.cwd = cwd;
    this.agentDir = agentDir;
    this.sessionManager = sessionManager;
    this.modelRegistry = modelRegistry;
    this.registrationBindings = new ExtensionRegistrationBindings(
      this.runtime,
      () => this.telemetryRecorder,
    );
    this.userHooks = new UserHookDispatcher(
      () =>
        readUserHooks({
          cwd: this.cwd,
          agentDir: this.agentDir,
          projectTrusted: this.isProjectTrustedFn(),
        }),
      undefined,
      () => this.cwd,
    );
    this.eventDispatcher = new ExtensionEventDispatcher({
      extensions: this.extensions,
      runtime: this.runtime,
      coreStatuslineHooks: this.coreStatuslineHooks,
      createContext: () => this.createContext(),
      emitUserHooks: (event) => this.emitUserHooks(event),
      emitError: (error) => this.emitError(error),
      getContextAppendCoordinator: () => this.contextAppendCoordinator,
      retainContextAppends,
      assertActive: () => this.assertActive(),
      getGeneration: () => this.generation,
      isGenerationCurrent: (generation) => this.generation === generation && !this.staleMessage,
    });
  }

  bindProfileIdentity(profileIdentityFn: () => ProfileIdentity | undefined): void {
    this.profileIdentityFn = profileIdentityFn;
  }

  private async emitUserHooks(event: UserHookEvent): Promise<void> {
    await this.userHooks.dispatch(event, (failure) => {
      this.emitError({
        extensionPath: "profile hooks",
        event: failure.event,
        error: failure.error.message,
        stack: failure.error.stack,
      });
    });
  }

  bindContextAppendAdmission(admission?: ContextAppendAdmission): void {
    this.contextAppendCoordinator = new ContextAppendCoordinator(admission);
  }

  bindTelemetryRecorder(recorder?: TelemetryRecorder): void {
    this.telemetryRecorder = recorder;
  }

  bindCore(
    actions: ExtensionActions,
    contextActions: ExtensionContextActions,
    providerActions?: {
      registerProvider?: (name: string, config: ProviderConfig) => void;
      registerNativeProvider?: (provider: Provider) => void;
      unregisterProvider?: (name: string) => void;
    },
  ): void {
    // Copy actions into the shared runtime (all extension APIs reference this)
    this.runtime.sendMessage = actions.sendMessage;
    this.runtime.sendUserMessage = actions.sendUserMessage;
    this.runtime.appendEntry = actions.appendEntry;
    this.runtime.setSessionName = actions.setSessionName;
    this.runtime.getSessionName = actions.getSessionName;
    this.runtime.setLabel = actions.setLabel;
    this.runtime.getActiveTools = actions.getActiveTools;
    this.runtime.getAllTools = actions.getAllTools;
    this.runtime.setActiveTools = actions.setActiveTools;
    this.runtime.refreshTools = actions.refreshTools;
    this.runtime.getCommands = actions.getCommands;
    this.runtime.setModel = actions.setModel;
    this.runtime.getThinkingLevel = actions.getThinkingLevel;
    this.runtime.setThinkingLevel = actions.setThinkingLevel;

    // Context actions (required)
    this.getModel = contextActions.getModel;
    this.isIdleFn = contextActions.isIdle;
    this.isProjectTrustedFn = contextActions.isProjectTrusted;
    this.getSignalFn = contextActions.getSignal;
    this.abortFn = contextActions.abort;
    this.hasPendingMessagesFn = contextActions.hasPendingMessages;
    this.subscribeQueueUpdatesFn = contextActions.subscribeQueueUpdates ?? (() => () => {});
    this.rewindConversationHandler =
      contextActions.rewindConversation ?? (async () => ({ cancelled: true }));
    this.shutdownHandler = contextActions.shutdown;
    this.getContextUsageFn = contextActions.getContextUsage;
    this.compactFn = contextActions.compact;
    this.getSystemPromptFn = contextActions.getSystemPrompt;
    this.getContextRuntimeSnapshotFn =
      contextActions.getContextRuntimeSnapshot ?? (() => undefined);
    this.getSystemPromptOptionsFn =
      contextActions.getSystemPromptOptions ?? (() => ({ cwd: this.cwd }));
    this.providerAuthHost = contextActions.providerAuth ?? unavailableProviderAuthHost;
    this.oauthHost = contextActions.oauth ?? unavailableOAuthHost;
    this.cheapQueryHost = contextActions.cheapQuery ?? unavailableCheapQueryHost;

    // Flush provider registrations queued during extension loading
    const failedProviderRegistrations: typeof this.runtime.pendingProviderRegistrations = [];
    for (const registration of this.runtime.pendingProviderRegistrations) {
      const { name, config, extensionPath } = registration;
      try {
        if (providerActions?.registerProvider) {
          providerActions.registerProvider(name, config);
        } else {
          this.modelRegistry.registerProvider(name, config);
        }
      } catch (err) {
        failedProviderRegistrations.push(registration);
        this.emitError({
          extensionPath,
          event: "register_provider",
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      }
    }
    this.runtime.pendingProviderRegistrations = failedProviderRegistrations;
    const failedNativeProviderRegistrations: typeof this.runtime.pendingNativeProviderRegistrations =
      [];
    for (const registration of this.runtime.pendingNativeProviderRegistrations) {
      const { provider, extensionPath } = registration;
      try {
        if (providerActions?.registerNativeProvider) {
          providerActions.registerNativeProvider(provider);
        } else {
          this.modelRegistry.registerProvider(provider);
        }
      } catch (err) {
        failedNativeProviderRegistrations.push(registration);
        this.emitError({
          extensionPath,
          event: "register_provider",
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      }
    }
    this.runtime.pendingNativeProviderRegistrations = failedNativeProviderRegistrations;

    // From this point on, provider registration/unregistration takes effect immediately
    // without requiring a /reload.
    this.runtime.registerProvider = (name, config) => {
      if (providerActions?.registerProvider) {
        providerActions.registerProvider(name, config);
        return;
      }
      this.modelRegistry.registerProvider(name, config);
    };
    this.runtime.registerNativeProvider = (provider) => {
      if (providerActions?.registerNativeProvider) {
        providerActions.registerNativeProvider(provider);
        return;
      }
      this.modelRegistry.registerProvider(provider);
    };
    this.runtime.unregisterProvider = (name) => {
      if (providerActions?.unregisterProvider) {
        providerActions.unregisterProvider(name);
        return;
      }
      this.modelRegistry.unregisterProvider(name);
    };
  }

  bindCommandContext(actions?: ExtensionCommandContextActions): void {
    if (actions) {
      this.waitForIdleFn = actions.waitForIdle;
      this.newSessionHandler = actions.newSession;
      this.forkHandler = actions.fork;
      this.navigateTreeHandler = actions.navigateTree;
      this.switchSessionHandler = actions.switchSession;
      this.changeDirectoryHandler = actions.changeDirectory;
      this.reloadHandler = actions.reload;
      this.materializeOptionalPackageHandler = actions.materializeOptionalPackage;
      return;
    }

    this.waitForIdleFn = async () => {};
    this.newSessionHandler = async () => ({ cancelled: false });
    this.forkHandler = async () => ({ cancelled: false });
    this.navigateTreeHandler = async () => ({ cancelled: false });
    this.switchSessionHandler = async () => ({ cancelled: false });
    this.changeDirectoryHandler = async () => {};
    this.reloadHandler = async () => {};
    this.materializeOptionalPackageHandler = async () => {};
  }

  bindPrompt(
    prompt?: (
      text: string,
      options?: { deliverAs?: "steer" | "followUp"; images?: ImageContent[] },
    ) => Promise<void>,
  ): void {
    this.promptFn = prompt ?? (async () => {});
  }

  setUIContext(uiContext?: ExtensionUIContext, mode: ExtensionMode = "print"): void {
    this.uiContext = uiContext ?? noOpUIContext;
    this.mode = mode;
  }

  getUIContext(): ExtensionUIContext {
    return this.uiContext;
  }

  hasUI(): boolean {
    return this.uiContext !== noOpUIContext;
  }

  getExtensionPaths(): string[] {
    return this.extensions.map((e) => e.path);
  }

  /** Display summaries for registry surfaces; see extension-summary.ts. */
  getExtensionSummaries(): ExtensionSummary[] {
    return buildExtensionSummaries(this.extensions);
  }

  /** Get all registered tools from all extensions (first registration per name wins). */
  getAllRegisteredTools(): RegisteredTool[] {
    const toolsByName = new Map<string, RegisteredTool>();
    for (const ext of this.extensions) {
      for (const tool of ext.tools.values()) {
        if (!toolsByName.has(tool.definition.name)) {
          toolsByName.set(tool.definition.name, this.registrationBindings.bindRegisteredTool(tool));
        }
      }
    }
    return Array.from(toolsByName.values());
  }

  /** Get a tool definition by name. Returns undefined if not found. */
  getToolDefinition(toolName: string): RegisteredTool["definition"] | undefined {
    for (const ext of this.extensions) {
      const tool = ext.tools.get(toolName);
      if (tool) {
        return this.registrationBindings.bindRegisteredTool(tool).definition;
      }
    }
    return undefined;
  }

  getFlags(): Map<string, ExtensionFlag> {
    const allFlags = new Map<string, ExtensionFlag>();
    for (const ext of this.extensions) {
      for (const [name, flag] of ext.flags) {
        if (!allFlags.has(name)) {
          allFlags.set(name, flag);
        }
      }
    }
    return allFlags;
  }

  setFlagValue(name: string, value: boolean | string): void {
    this.runtime.flagValues.set(name, value);
  }

  getFlagValues(): Map<string, boolean | string> {
    return new Map(this.runtime.flagValues);
  }

  getShortcuts(resolvedKeybindings: KeybindingsConfig): Map<KeyId, ExtensionShortcut> {
    this.shortcutDiagnostics = [];
    const builtinKeybindings = buildBuiltinKeybindings(resolvedKeybindings);
    const extensionShortcuts = new Map<KeyId, ExtensionShortcut>();

    const addDiagnostic = (message: string, extensionPath: string) => {
      this.shortcutDiagnostics.push({ type: "warning", message, path: extensionPath });
    };

    for (const ext of this.extensions) {
      for (const [key, shortcut] of ext.shortcuts) {
        const normalizedKey = key.toLowerCase() as KeyId;

        const builtInKeybinding = builtinKeybindings[normalizedKey];
        if (builtInKeybinding?.restrictOverride === true) {
          addDiagnostic(
            `Extension shortcut '${key}' from ${shortcut.extensionPath} conflicts with built-in shortcut. Skipping.`,
            shortcut.extensionPath,
          );
          continue;
        }

        if (builtInKeybinding?.restrictOverride === false) {
          addDiagnostic(
            `Extension shortcut conflict: '${key}' is built-in shortcut for ${builtInKeybinding.keybinding} and ${shortcut.extensionPath}. Using ${shortcut.extensionPath}.`,
            shortcut.extensionPath,
          );
        }

        const existingExtensionShortcut = extensionShortcuts.get(normalizedKey);
        if (existingExtensionShortcut) {
          addDiagnostic(
            `Extension shortcut conflict: '${key}' registered by both ${existingExtensionShortcut.extensionPath} and ${shortcut.extensionPath}. Using ${shortcut.extensionPath}.`,
            shortcut.extensionPath,
          );
        }
        extensionShortcuts.set(normalizedKey, this.registrationBindings.bindShortcut(shortcut));
      }
    }
    return extensionShortcuts;
  }

  getShortcutDiagnostics(): ResourceDiagnostic[] {
    return this.shortcutDiagnostics;
  }

  invalidate(message = STALE_EXTENSION_CONTEXT_MESSAGE): void {
    this.generation++;
    if (!this.staleMessage) {
      this.staleMessage = message;
      this.runtime.invalidate(message);
    }
  }

  authorizeToolCall(request: AuthorityRequest): Promise<AuthorityDecision> {
    return this.runtime.toolAuthority.authorize(request);
  }

  /** Read session-owned authority posture without exposing policy rules or arguments. */
  getToolAuthoritySnapshot(): ToolAuthoritySnapshot {
    const authority = this.runtime.toolAuthority;
    const permissionAuthority = authority.permissionAuthorityService();
    return {
      posture: authority.currentSessionPosture(),
      bypass: authority.isBypassed(),
      ceiling: authority.ceiling(),
      permissionAuthority: permissionAuthority !== undefined,
      quarantine: permissionAuthority?.quarantineState() ?? { tainted: false },
    };
  }

  resetAuthoritySession(): void {
    this.runtime.toolAuthority.resetSession();
  }

  clearAuthorityLedger(reason: string): void {
    this.runtime.toolAuthority.clearLedger(reason);
  }

  currentSessionMode(): SessionMode {
    return this.runtime.toolAuthority.currentSessionMode();
  }

  cycleSessionMode(): SessionMode {
    return this.runtime.toolAuthority.cycleSessionMode();
  }

  private assertActive(): void {
    if (this.staleMessage) {
      throw new Error(this.staleMessage);
    }
  }

  private isGenerationCurrent(generation: number): boolean {
    return this.generation === generation && this.staleMessage === undefined;
  }

  onError(listener: ExtensionErrorListener): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  /** Bind the package-owned interactive HUD without registering an extension. */
  setCoreStatuslineLiveHooks(hooks: StatuslineLiveHooks | undefined): void {
    this.coreStatuslineHooks.set(hooks);
  }

  /** Bind core-owned local telemetry without registering an extension. */
  setCoreLocalTelemetryHooks(hooks: LocalTelemetryLiveHooks | undefined): void {
    this.coreLocalTelemetryHooks.set(hooks);
  }

  setCoreEntryRenderer(customType: string, renderer: EntryRenderer): void {
    this.coreEntryRenderers.set(customType, renderer);
  }

  appendEntry(customType: string, data?: unknown): void {
    this.assertActive();
    this.runtime.appendEntry(customType, data);
  }

  emitError(error: ExtensionErrorInput): void {
    const normalized = normalizeExtensionError(error);
    this.telemetryRecorder?.record({
      kind: "error",
      code: `extension.${normalized.event}`,
      stack: normalized.stack,
    });
    for (const listener of this.errorListeners) {
      listener(normalized);
    }
  }

  hasHandlers(eventType: string): boolean {
    if (
      eventType === "session_shutdown" &&
      (this.coreStatuslineHooks.bound || this.coreLocalTelemetryHooks.bound)
    ) {
      return true;
    }
    if (
      (eventType === "before_provider_request" || eventType === "after_provider_response") &&
      this.coreLocalTelemetryHooks.bound
    ) {
      return true;
    }
    for (const ext of this.extensions) {
      const handlers = ext.handlers.get(eventType);
      if (handlers && handlers.length > 0) {
        return true;
      }
    }
    return false;
  }

  getMessageRenderer(customType: string): MessageRenderer | undefined {
    for (const ext of this.extensions) {
      const renderer = ext.messageRenderers.get(customType);
      if (renderer) {
        return this.registrationBindings.bindAuthority(renderer);
      }
    }
    return undefined;
  }

  getEntryRenderer(customType: string): EntryRenderer | undefined {
    const coreRenderer = this.coreEntryRenderers.get(customType);
    if (coreRenderer !== undefined) return coreRenderer;
    for (const ext of this.extensions) {
      const renderer = ext.entryRenderers?.get(customType);
      if (renderer) {
        return this.registrationBindings.bindAuthority(renderer);
      }
    }
    return undefined;
  }

  private resolveRegisteredCommands(): ResolvedCommand[] {
    const commands: RegisteredCommand[] = [];
    const counts = new Map<string, number>();

    for (const ext of this.extensions) {
      for (const command of ext.commands.values()) {
        commands.push(command);
        counts.set(command.name, (counts.get(command.name) ?? 0) + 1);
      }
    }

    const seen = new Map<string, number>();
    const takenInvocationNames = new Set<string>();

    const resolved = commands.map((command) => {
      const occurrence = (seen.get(command.name) ?? 0) + 1;
      seen.set(command.name, occurrence);

      let invocationName =
        (counts.get(command.name) ?? 0) > 1 ? `${command.name}:${occurrence}` : command.name;

      if (takenInvocationNames.has(invocationName)) {
        let suffix = occurrence;
        do {
          suffix++;
          invocationName = `${command.name}:${suffix}`;
        } while (takenInvocationNames.has(invocationName));
      }

      takenInvocationNames.add(invocationName);
      return this.registrationBindings.bindCommand({
        ...command,
        invocationName,
      });
    });

    const rules = readCommandRules({
      cwd: this.cwd,
      agentDir: getAgentDir(),
      projectTrusted: this.isProjectTrustedFn(),
    });
    if (rules === undefined) return resolved;
    return applyCommandRules(resolved, rules).map((command) => {
      if (!rules.disabled.has(command.name)) return command;
      return {
        ...command,
        disabled: true,
        disabledRemedy: "remove it from commands.disabled",
        handler: async (_args, ctx) => {
          ctx.ui.notify(
            `command: /${command.invocationName} disabled — remove it from commands.disabled`,
            "warning",
          );
        },
      };
    });
  }

  getModelRegistry(): ModelRegistry {
    return this.modelRegistry;
  }

  getRegisteredCommands(): ResolvedCommand[] {
    return this.resolveRegisteredCommands();
  }

  getSettingsTabs(): readonly SettingsTabContribution[] {
    const tabs: SettingsTabContribution[] = [];
    for (const extension of this.extensions) {
      tabs.push(...(extension.settingsTabs?.values() ?? []));
    }
    return tabs;
  }

  /** Adapt extension-owned settings registrations to the interactive host seam. */
  getSettingsContributions(): readonly SettingsContribution[] {
    const rows: SettingsContribution[] = [];
    for (const extension of this.extensions) {
      for (const row of extension.settingsRows?.values() ?? [])
        rows.push(this.adaptSettingsRow(row));
    }
    const routes: SettingsRouteRegistration[] = [];
    for (const extension of this.extensions) routes.push(...extension.settingsRoutes.values());
    rows.push(
      ...routes.map((route) => {
        // Bundled routes may carry host-only direct content without widening
        // the published extension API's compatibility registration.
        const content = (route as InternalSettingsRoute).content;
        return {
          id: route.id,
          tab: route.category,
          category: route.category,
          label: route.label,
          description: route.description,
          currentValue: this.readSettingsValue(route.id, () => route.currentValue()),
          open: () =>
            this.runSettingsCallback(route.id, "settings route", () =>
              route.open(this.createCommandContext()),
            ),
          ...(content === undefined
            ? {}
            : {
                content: (host: SettingsContentHost): SettingsContentComponent =>
                  createGuardedSettingsContent({
                    host,
                    create: () => content(this.createCommandContext(), host),
                    report: (event, error) => {
                      this.emitError({
                        extensionPath: `settings:${route.id}`,
                        event,
                        error: error instanceof Error ? error.message : String(error),
                      });
                    },
                  }),
              }),
        };
      }),
    );
    return rows;
  }

  private adaptSettingsRow(row: SettingsRowRegistration): SettingsContribution {
    return {
      id: row.id,
      tab: row.tab,
      category: row.tab,
      ...(row.group === undefined ? {} : { group: row.group }),
      label: row.label,
      description: row.description,
      currentValue: this.readSettingsValue(row.id, () => row.currentValue()),
      ...(row.values === undefined ? {} : { values: [...row.values] }),
      ...(row.open === undefined
        ? {}
        : {
            open: () =>
              this.runSettingsCallback(row.id, "settings row", () =>
                row.open?.(this.createCommandContext()),
              ),
          }),
      ...(row.change === undefined
        ? {}
        : {
            change: (value: string) =>
              this.runSettingsCallback(row.id, "settings row", () =>
                row.change?.(value, this.createCommandContext()),
              ),
          }),
    };
  }

  private readSettingsValue(id: string, read: () => string): string {
    try {
      const value: unknown = read();
      return typeof value === "string" ? value : String(value);
    } catch (error: unknown) {
      this.emitError({
        extensionPath: `settings:${id}`,
        event: "settings value",
        error: error instanceof Error ? error.message : String(error),
      });
      return "unavailable";
    }
  }

  private runSettingsCallback(
    id: string,
    event: string,
    callback: () => Promise<void> | void,
  ): void {
    try {
      const result = callback();
      if (result === undefined) return;
      void result.catch((error: unknown) => {
        this.emitError({
          extensionPath: `settings:${id}`,
          event,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    } catch (error: unknown) {
      this.emitError({
        extensionPath: `settings:${id}`,
        event,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  getCommand(name: string): ResolvedCommand | undefined {
    return this.resolveRegisteredCommands().find((command) => command.invocationName === name);
  }

  /**
   * Request a graceful shutdown. Called by extension tools and event handlers.
   * The actual shutdown behavior is provided by the mode via bindExtensions().
   */
  shutdown(): void {
    this.shutdownHandler();
  }

  getActiveTools(): string[] {
    this.assertActive();
    return this.runtime.getActiveTools();
  }

  /**
   * Create an ExtensionContext for use in event handlers and tool execution.
   * Context values are resolved at call time, so changes via bindCore/bindUI are reflected.
   */
  createContext(): ExtensionContext {
    // oxlint-disable-next-line typescript/no-this-alias -- object-literal getters cannot be arrow functions; keep a stable runner reference for closures.
    const runner = this;
    const getModel = this.getModel;
    return {
      get ui() {
        runner.assertActive();
        return runner.uiContext;
      },
      get mode() {
        runner.assertActive();
        return runner.mode;
      },
      get hasUI() {
        runner.assertActive();
        return runner.hasUI();
      },
      get cwd() {
        runner.assertActive();
        return runner.cwd;
      },
      get sessionManager() {
        runner.assertActive();
        return runner.sessionManager;
      },
      get modelRegistry() {
        runner.assertActive();
        return runner.modelRegistry;
      },
      get model() {
        runner.assertActive();
        return getModel();
      },
      get thinkingLevel() {
        runner.assertActive();
        return runner.runtime.getThinkingLevel();
      },
      isIdle: () => {
        runner.assertActive();
        return runner.isIdleFn();
      },
      isProjectTrusted: () => {
        runner.assertActive();
        return runner.isProjectTrustedFn();
      },
      get activeProfileName() {
        runner.assertActive();
        return resolveProfileName({
          cwd: runner.cwd,
          agentDir: runner.agentDir,
          projectTrusted: runner.isProjectTrustedFn(),
        });
      },
      get profileIdentity() {
        runner.assertActive();
        return runner.profileIdentityFn();
      },
      readScopedSettings: (name) => {
        runner.assertActive();
        return createScopedSettingsReader({
          cwd: runner.cwd,
          agentDir: runner.agentDir,
          projectTrusted: runner.isProjectTrustedFn(),
        })(name);
      },
      updateScopedSettings: (name, update) => {
        runner.assertActive();
        return createScopedSettingsUpdater({
          cwd: runner.cwd,
          agentDir: runner.agentDir,
          projectTrusted: runner.isProjectTrustedFn(),
        })(name, update);
      },
      get signal() {
        runner.assertActive();
        return runner.getSignalFn();
      },
      abort: () => {
        runner.assertActive();
        runner.abortFn();
      },
      hasPendingMessages: () => {
        runner.assertActive();
        return runner.hasPendingMessagesFn();
      },
      subscribeQueueUpdates: (listener) => {
        runner.assertActive();
        return runner.subscribeQueueUpdatesFn(listener);
      },
      rewindConversation: async (targetId) => {
        runner.assertActive();
        return await runner.rewindConversationHandler(targetId);
      },
      shutdown: () => {
        runner.assertActive();
        runner.shutdownHandler();
      },
      getContextUsage: () => {
        runner.assertActive();
        return runner.getContextUsageFn();
      },
      compact: (options) => {
        runner.assertActive();
        runner.compactFn(options);
      },
      getSystemPrompt: () => {
        runner.assertActive();
        return runner.getSystemPromptFn();
      },
      getContextRuntimeSnapshot: () => {
        runner.assertActive();
        return runner.getContextRuntimeSnapshotFn();
      },
      providerAuth: async (request) => {
        runner.assertActive();
        const projectedRequest = projectProviderAuthRequest(request);
        const hostResult = await runner.providerAuthHost(projectedRequest);
        return projectProviderAuthResult(hostResult);
      },
      get oauth() {
        runner.assertActive();
        return projectOAuthHost(runner.oauthHost);
      },
      cheapQuery: async (request) => {
        runner.assertActive();
        const projectedRequest = projectCheapQueryRequest(request);
        if (projectedRequest === undefined) return { status: "unavailable", reason: "failed" };
        return projectCheapQueryResult(await runner.cheapQueryHost(projectedRequest));
      },
      safeHttpGet: async (request) => {
        runner.assertActive();
        return await safeHttpGet(request, defaultSafeHttpIO());
      },
    };
  }

  createCommandContext(): ExtensionCommandContext {
    // Use property descriptors instead of object spread so the guarded getters from
    // createContext() stay lazy. A spread would eagerly read them once and freeze the
    // old values into the returned object, bypassing stale-instance checks.
    const context = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(this.createContext()),
    ) as ExtensionCommandContext;
    context.prompt = (text, options) => {
      this.assertActive();
      return this.promptFn(text, options);
    };
    context.getSystemPromptOptions = () => {
      this.assertActive();
      return this.getSystemPromptOptionsFn();
    };
    context.waitForIdle = () => {
      this.assertActive();
      return this.waitForIdleFn();
    };
    context.newSession = (options) => {
      this.assertActive();
      return this.newSessionHandler(options);
    };
    context.fork = (entryId, options) => {
      this.assertActive();
      return this.forkHandler(entryId, options);
    };
    context.navigateTree = (targetId, options) => {
      this.assertActive();
      return this.navigateTreeHandler(targetId, options);
    };
    context.switchSession = (sessionPath, options) => {
      this.assertActive();
      return this.switchSessionHandler(sessionPath, options);
    };
    context.changeDirectory = (cwd, options) => {
      this.assertActive();
      return this.changeDirectoryHandler(cwd, options);
    };
    context.reload = () => {
      this.assertActive();
      return this.reloadHandler();
    };
    context.materializeOptionalPackage = (receipt) => {
      this.assertActive();
      return this.materializeOptionalPackageHandler(receipt);
    };
    return context;
  }

  private isSessionBeforeEvent(event: RunnerEmitEvent): event is SessionBeforeEvent {
    return (
      event.type === "session_before_switch" ||
      event.type === "session_before_fork" ||
      event.type === "session_before_compact" ||
      event.type === "session_before_tree"
    );
  }

  async emit<TEvent extends RunnerEmitEvent>(event: TEvent): Promise<RunnerEmitResult<TEvent>> {
    const generation = this.generation;
    if (isUserHookEvent(event.type)) await this.emitUserHooks(event.type);
    if (!this.isGenerationCurrent(generation)) return undefined as RunnerEmitResult<TEvent>;
    const ctx = this.createContext();
    await this.coreStatuslineHooks.dispatch(event, ctx);
    await this.coreLocalTelemetryHooks.dispatch(event, ctx);
    let result: SessionBeforeEventResult | undefined;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get(event.type);
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (!this.isGenerationCurrent(generation)) return undefined as RunnerEmitResult<TEvent>;

          if (this.isSessionBeforeEvent(event) && handlerResult) {
            result = handlerResult as SessionBeforeEventResult;
            if (result.cancel) {
              return result as RunnerEmitResult<TEvent>;
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: event.type,
            error: message,
            stack,
          });
        }
      }
    }

    return result as RunnerEmitResult<TEvent>;
  }

  async emitMessageEnd(event: MessageEndEvent): Promise<AgentMessage | undefined> {
    return this.eventDispatcher.emitMessageEnd(event);
  }

  async emitToolResult(event: ToolResultEvent): Promise<ToolResultEventResult | undefined> {
    return this.eventDispatcher.emitToolResult(event);
  }

  async emitToolCall(event: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
    return this.eventDispatcher.emitToolCall(event);
  }

  async emitUserBash(event: UserBashEvent): Promise<UserBashEventResult | undefined> {
    return this.eventDispatcher.emitUserBash(event);
  }

  async emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
    return this.eventDispatcher.emitContext(messages);
  }

  async emitBeforeProviderRequest(payload: unknown): Promise<unknown> {
    const currentPayload = await this.eventDispatcher.emitBeforeProviderRequest(payload);
    await this.coreLocalTelemetryHooks.beforeProviderRequest();
    return currentPayload;
  }

  async emitBeforeProviderHeaders(headers: ProviderHeaders): Promise<ProviderHeaders> {
    return this.eventDispatcher.emitBeforeProviderHeaders(headers);
  }

  async emitBeforeAgentStart(
    prompt: string,
    images: ImageContent[] | undefined,
    systemPrompt: string,
    systemPromptOptions: BuildSystemPromptOptions,
  ): Promise<BeforeAgentStartCombinedResult | undefined> {
    return this.eventDispatcher.emitBeforeAgentStart(
      prompt,
      images,
      systemPrompt,
      systemPromptOptions,
    );
  }

  async emitResourcesDiscover(
    cwd: string,
    reason: ResourcesDiscoverEvent["reason"],
  ): Promise<{
    skillPaths: Array<{ path: string; extensionPath: string }>;
    promptPaths: Array<{ path: string; extensionPath: string }>;
    themePaths: Array<{ path: string; extensionPath: string }>;
  }> {
    return this.eventDispatcher.emitResourcesDiscover(cwd, reason);
  }

  /** Emit input event. Transforms chain, "handled" short-circuits. */
  async emitInput(
    text: string,
    images: ImageContent[] | undefined,
    source: InputSource,
    streamingBehavior?: "steer" | "followUp",
  ): Promise<InputEventResult> {
    return this.eventDispatcher.emitInput(text, images, source, streamingBehavior);
  }
}
