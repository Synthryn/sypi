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
import type { ResourceDiagnostic } from "../diagnostics.ts";
import {
  type ContextAppendAdmission,
  ContextAppendCoordinator,
  type ContextAppendReservation,
} from "../context-append.ts";
import type { KeybindingsConfig } from "../keybindings.ts";
import type { ModelRegistry } from "../model-registry.ts";
import type { RequirementDisclosure } from "../package-manager.ts";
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
import type { BuildSystemPromptOptions } from "../system-prompt.ts";
import type { TelemetryRecorder } from "../telemetry-projection.ts";
import {
  runWithToolAuthority,
  type AuthorityDecision,
  type AuthorityRequest,
} from "../tool-authority.ts";
import { sanitizeToolPairs } from "../tool-pairs.ts";
import type {
  BeforeAgentStartEvent,
  BeforeAgentStartEventResult,
  BeforeProviderHeadersEvent,
  BeforeProviderRequestEvent,
  CheapQueryHost,
  CheapQueryRequest,
  CheapQueryResult,
  CompactOptions,
  ContextEvent,
  ContextEventResult,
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
  ExtensionOAuthDeviceCode,
  ExtensionOAuthHost,
  ExtensionOAuthTokens,
  ExtensionRuntime,
  SettingsRouteRegistration,
  ExtensionShortcut,
  ExtensionUIContext,
  InputEvent,
  InputEventResult,
  InputSource,
  LoadExtensionsResult,
  MessageEndEvent,
  MessageEndEventResult,
  MessageRenderer,
  ProjectTrustContext,
  ProjectTrustEvent,
  ProjectTrustEventResult,
  ProviderAuthCatalogEntry,
  ProviderAuthHost,
  ProviderAuthMethod,
  ProviderAuthRequest,
  ProviderAuthResult,
  ProviderAuthStatus,
  ProviderConfig,
  RegisteredCommand,
  RegisteredTool,
  ReplacedSessionContext,
  ResolvedCommand,
  ResourcesDiscoverEvent,
  ResourcesDiscoverResult,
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
import type { SettingsContribution } from "../tui/settings-contributions.ts";
import type { StatuslineLiveHooks } from "../statusline-live-hooks.ts";

type ExtensionErrorInput = Omit<ExtensionError, "stack"> & { stack?: string | undefined };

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
type RunnerEmitEvent = Exclude<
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

export type ReloadHandler = () => Promise<void>;

export type ShutdownHandler = () => void;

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

function projectCheapQueryRequest(request: CheapQueryRequest): CheapQueryRequest | undefined {
  if (typeof request !== "object" || request === null || typeof request.prompt !== "string")
    return undefined;
  if (request.system !== undefined && typeof request.system !== "string") return undefined;
  return Object.freeze({
    prompt: request.prompt,
    ...(request.system === undefined ? {} : { system: request.system }),
    ...(request.schema === undefined ? {} : { schema: request.schema }),
  });
}

function projectCheapQueryResult(result: CheapQueryResult): CheapQueryResult {
  const receipt = result.status === "ok" ? result.receipt : undefined;
  if (
    result.status === "ok" &&
    typeof result.text === "string" &&
    receipt !== undefined &&
    receipt.prefix.algorithm === "sha256" &&
    /^[a-f0-9]{64}$/u.test(receipt.prefix.digest) &&
    /^[a-f0-9]{32}$/u.test(receipt.sideRequestId) &&
    ["hit", "partial", "miss", "uncached"].includes(receipt.state) &&
    [receipt.cacheRead, receipt.cacheWrite, receipt.uncachedInput].every(
      (value) => Number.isFinite(value) && value >= 0,
    )
  ) {
    const prefix = Object.freeze({
      algorithm: "sha256" as const,
      digest: receipt.prefix.digest,
    });
    const projectedReceipt = Object.freeze({
      prefix,
      sideRequestId: receipt.sideRequestId,
      state: receipt.state,
      cacheRead: receipt.cacheRead,
      cacheWrite: receipt.cacheWrite,
      uncachedInput: receipt.uncachedInput,
    });
    return Object.freeze({ status: "ok", text: result.text, receipt: projectedReceipt });
  }
  const reason = result.status === "unavailable" ? result.reason : "failed";
  if (["disabled", "provider", "budget", "cancelled", "failed"].includes(reason)) {
    return Object.freeze({ status: "unavailable", reason });
  }
  return Object.freeze({ status: "unavailable", reason: "failed" });
}

const PROVIDER_AUTH_METHODS: readonly ProviderAuthMethod[] = ["oauth", "api-key", "enterprise"];

const isProviderAuthMethod = (value: unknown): value is ProviderAuthMethod =>
  typeof value === "string" && (PROVIDER_AUTH_METHODS as readonly string[]).includes(value);

const requireProviderAuthString = (value: unknown, field: string): string => {
  if (typeof value !== "string") throw new Error(`provider-auth: invalid ${field}`);
  return value;
};

const requireOAuthString = (value: unknown, field: string): string => {
  if (typeof value !== "string" || value === "")
    throw new Error(`extension-oauth: invalid ${field}`);
  return value;
};

const requireOAuthTimeout = (value: unknown): number => {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error("extension-oauth: invalid timeout");
  }
  return value;
};

function projectOAuthRecord(
  value: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const projected: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    projected[requireOAuthString(key, "parameter name")] = requireOAuthString(
      entry,
      "parameter value",
    );
  }
  return Object.freeze(projected);
}

function projectOAuthTokens(tokens: ExtensionOAuthTokens): ExtensionOAuthTokens {
  const access = requireOAuthString(tokens.access, "access token");
  const refresh = tokens.refresh;
  const expires = tokens.expires;
  if (refresh !== undefined && typeof refresh !== "string") {
    throw new Error("extension-oauth: invalid refresh token");
  }
  if (expires !== undefined && !Number.isFinite(expires)) {
    throw new Error("extension-oauth: invalid expiry");
  }
  return Object.freeze({
    access,
    ...(refresh === undefined ? {} : { refresh }),
    ...(expires === undefined ? {} : { expires }),
  });
}

function projectOAuthHost(host: ExtensionOAuthHost): ExtensionOAuthHost {
  return Object.freeze({
    credentials: Object.freeze({
      get: async (service: string, account: string) =>
        await host.credentials.get(
          requireOAuthString(service, "credential service"),
          requireOAuthString(account, "credential account"),
        ),
      set: async (service: string, account: string, secret: string) => {
        await host.credentials.set(
          requireOAuthString(service, "credential service"),
          requireOAuthString(account, "credential account"),
          requireOAuthString(secret, "credential secret"),
        );
      },
      delete: async (service: string, account: string) =>
        await host.credentials.delete(
          requireOAuthString(service, "credential service"),
          requireOAuthString(account, "credential account"),
        ),
    }),
    authorizeDevice: async (request: Parameters<ExtensionOAuthHost["authorizeDevice"]>[0]) => {
      if (typeof request.onDeviceCode !== "function") {
        throw new Error("extension-oauth: invalid device-code callback");
      }
      const tokens = await host.authorizeDevice(
        Object.freeze({
          deviceAuthUrl: requireOAuthString(request.deviceAuthUrl, "device authorization endpoint"),
          tokenUrl: requireOAuthString(request.tokenUrl, "token endpoint"),
          clientId: requireOAuthString(request.clientId, "client id"),
          ...(request.scopes === undefined
            ? {}
            : {
                scopes: Object.freeze(
                  request.scopes.map((scope) => requireOAuthString(scope, "scope")),
                ),
              }),
          ...(request.deviceParams === undefined
            ? {}
            : { deviceParams: projectOAuthRecord(request.deviceParams) }),
          ...(request.tokenParams === undefined
            ? {}
            : { tokenParams: projectOAuthRecord(request.tokenParams) }),
          ...(request.headers === undefined
            ? {}
            : { headers: projectOAuthRecord(request.headers) }),
          ...(request.timeoutMs === undefined
            ? {}
            : { timeoutMs: requireOAuthTimeout(request.timeoutMs) }),
          ...(request.signal === undefined ? {} : { signal: request.signal }),
          onDeviceCode: (info: ExtensionOAuthDeviceCode) =>
            request.onDeviceCode(
              Object.freeze({
                userCode: requireOAuthString(info.userCode, "user code"),
                verificationUri: requireOAuthString(info.verificationUri, "verification uri"),
                ...(info.verificationUriComplete === undefined
                  ? {}
                  : {
                      verificationUriComplete: requireOAuthString(
                        info.verificationUriComplete,
                        "complete verification uri",
                      ),
                    }),
                ...(info.intervalSeconds === undefined
                  ? {}
                  : { intervalSeconds: requireOAuthTimeout(info.intervalSeconds) }),
                ...(info.expiresInSeconds === undefined
                  ? {}
                  : { expiresInSeconds: requireOAuthTimeout(info.expiresInSeconds) }),
              }),
            ),
        }),
      );
      return projectOAuthTokens(tokens);
    },
    authorizeCode: async (request: Parameters<ExtensionOAuthHost["authorizeCode"]>[0]) => {
      if (typeof request.onAuthUrl !== "function") {
        throw new Error("extension-oauth: invalid authorization callback");
      }
      const tokens = await host.authorizeCode(
        Object.freeze({
          authUrl: requireOAuthString(request.authUrl, "authorization endpoint"),
          tokenUrl: requireOAuthString(request.tokenUrl, "token endpoint"),
          clientId: requireOAuthString(request.clientId, "client id"),
          ...(request.clientSecret === undefined
            ? {}
            : { clientSecret: requireOAuthString(request.clientSecret, "client secret") }),
          redirectUri: requireOAuthString(request.redirectUri, "redirect uri"),
          ...(request.scopes === undefined
            ? {}
            : {
                scopes: Object.freeze(
                  request.scopes.map((scope: string) => requireOAuthString(scope, "scope")),
                ),
              }),
          ...(request.authParams === undefined
            ? {}
            : { authParams: projectOAuthRecord(request.authParams) }),
          ...(request.tokenParams === undefined
            ? {}
            : { tokenParams: projectOAuthRecord(request.tokenParams) }),
          ...(request.tokenHeaders === undefined
            ? {}
            : { tokenHeaders: projectOAuthRecord(request.tokenHeaders) }),
          ...(request.timeoutMs === undefined
            ? {}
            : { timeoutMs: requireOAuthTimeout(request.timeoutMs) }),
          onAuthUrl: request.onAuthUrl,
        }),
      );
      return projectOAuthTokens(tokens);
    },
    refreshCode: async (request: Parameters<ExtensionOAuthHost["refreshCode"]>[0]) =>
      projectOAuthTokens(
        await host.refreshCode(
          Object.freeze({
            tokenUrl: requireOAuthString(request.tokenUrl, "token endpoint"),
            clientId: requireOAuthString(request.clientId, "client id"),
            ...(request.clientSecret === undefined
              ? {}
              : { clientSecret: requireOAuthString(request.clientSecret, "client secret") }),
            refreshToken: requireOAuthString(request.refreshToken, "refresh token"),
            ...(request.tokenParams === undefined
              ? {}
              : { tokenParams: projectOAuthRecord(request.tokenParams) }),
            ...(request.tokenHeaders === undefined
              ? {}
              : { tokenHeaders: projectOAuthRecord(request.tokenHeaders) }),
            ...(request.timeoutMs === undefined
              ? {}
              : { timeoutMs: requireOAuthTimeout(request.timeoutMs) }),
          }),
        ),
      ),
  });
}

/** Project a request to only declared fields so nothing extra reaches the host. */
const projectProviderAuthRequest = (request: ProviderAuthRequest): ProviderAuthRequest => {
  const op = request.op;
  switch (op) {
    case "catalog":
      return Object.freeze({ op: "catalog" });
    case "status":
      return Object.freeze({
        op: "status",
        provider: requireProviderAuthString(request.provider, "request provider"),
      });
    case "authenticate": {
      const provider = requireProviderAuthString(request.provider, "request provider");
      const method = request.method;
      if (method === undefined) return Object.freeze({ op: "authenticate", provider });
      if (!isProviderAuthMethod(method)) throw new Error("provider-auth: invalid request method");
      return Object.freeze({ op: "authenticate", provider, method });
    }
    case "remove":
      return Object.freeze({
        op: "remove",
        provider: requireProviderAuthString(request.provider, "request provider"),
      });
    default:
      throw new Error("provider-auth: invalid request op");
  }
};

const projectProviderAuthStatus = (status: ProviderAuthStatus): ProviderAuthStatus => {
  const provider = requireProviderAuthString(status.provider, "result provider");
  const configured = status.configured === true;
  const method = status.method;
  return Object.freeze(
    isProviderAuthMethod(method) ? { provider, configured, method } : { provider, configured },
  );
};

const projectProviderAuthCatalogEntry = (
  entry: ProviderAuthCatalogEntry,
): ProviderAuthCatalogEntry => {
  const preferredMethod = entry.preferredMethod;
  if (!isProviderAuthMethod(preferredMethod))
    throw new Error("provider-auth: invalid result method");
  const fallbackSource: readonly unknown[] = Array.isArray(entry.fallbackMethods)
    ? entry.fallbackMethods
    : [];
  return Object.freeze({
    provider: requireProviderAuthString(entry.provider, "result provider"),
    name: requireProviderAuthString(entry.name, "result name"),
    preferredMethod,
    fallbackMethods: Object.freeze(fallbackSource.filter(isProviderAuthMethod)),
    risk: requireProviderAuthString(entry.risk, "result risk"),
  });
};

/** Project a host result to only declared fields so nothing extra reaches the extension. */
const projectProviderAuthResult = (result: ProviderAuthResult): ProviderAuthResult => {
  const op = result.op;
  switch (op) {
    case "catalog":
      return Object.freeze({
        op: "catalog",
        providers: Object.freeze(
          (Array.isArray(result.providers) ? result.providers : []).map(
            projectProviderAuthCatalogEntry,
          ),
        ),
      });
    case "status":
      return Object.freeze({ op: "status", status: projectProviderAuthStatus(result.status) });
    case "authenticate":
      return Object.freeze({
        op: "authenticate",
        status: projectProviderAuthStatus(result.status),
      });
    case "remove":
      return Object.freeze({ op: "remove", status: projectProviderAuthStatus(result.status) });
    default:
      throw new Error("provider-auth: invalid result op");
  }
};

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
  private coreStatuslineLiveHooks: StatuslineLiveHooks | undefined;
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
  private getSignalFn: () => AbortSignal | undefined = () => undefined;
  private waitForIdleFn: () => Promise<void> = async () => {};
  private abortFn: () => void = () => {};
  private hasPendingMessagesFn: () => boolean = () => false;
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
  private reloadHandler: ReloadHandler = async () => {};
  private materializeOptionalPackageHandler: (receipt: RequirementDisclosure) => Promise<void> =
    async () => {};
  private shutdownHandler: ShutdownHandler = () => {};
  private shortcutDiagnostics: ResourceDiagnostic[] = [];
  private commandDiagnostics: ResourceDiagnostic[] = [];
  private staleMessage: string | undefined;
  private authorityCallbacks = new WeakMap<object, object>();
  private usageCallbacks = new WeakMap<object, Map<string, object>>();
  private authorityTools = new WeakMap<RegisteredTool, RegisteredTool>();
  private authorityShortcuts = new WeakMap<ExtensionShortcut, ExtensionShortcut>();
  private readonly userHooks: UserHookDispatcher;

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

  private bindAuthority<TArgs extends unknown[], TResult>(
    callback: (...args: TArgs) => TResult,
  ): (...args: TArgs) => TResult {
    const cached = this.authorityCallbacks.get(callback);
    if (cached !== undefined) return cached as (...args: TArgs) => TResult;
    const wrapped = (...args: TArgs): TResult =>
      runWithToolAuthority(this.runtime.toolAuthority, () => callback(...args));
    this.authorityCallbacks.set(callback, wrapped);
    return wrapped;
  }

  private bindUsage<TArgs extends unknown[], TResult>(
    kind: "tool" | "command",
    name: string,
    callback: (...args: TArgs) => TResult,
  ): (...args: TArgs) => TResult {
    const key = `${kind}\0${name}`;
    const cached = this.usageCallbacks.get(callback)?.get(key);
    if (cached !== undefined) return cached as (...args: TArgs) => TResult;
    const authorized = this.bindAuthority(callback);
    const wrapped = (...args: TArgs): TResult => {
      this.telemetryRecorder?.record({ kind, name, count: 1 });
      return authorized(...args);
    };
    const callbacks = this.usageCallbacks.get(callback) ?? new Map<string, object>();
    callbacks.set(key, wrapped);
    this.usageCallbacks.set(callback, callbacks);
    return wrapped;
  }

  private bindRegisteredTool(tool: RegisteredTool): RegisteredTool {
    const cached = this.authorityTools.get(tool);
    if (cached !== undefined) return cached;
    const definition = tool.definition;
    const prepareArguments = definition.prepareArguments;
    const prepareExecutionArguments = definition.prepareExecutionArguments;
    const renderCall = definition.renderCall;
    const renderResult = definition.renderResult;
    const wrapped: RegisteredTool = {
      ...tool,
      definition: {
        ...definition,
        execute: this.bindUsage("tool", definition.name, definition.execute),
        ...(prepareArguments === undefined
          ? {}
          : { prepareArguments: this.bindAuthority(prepareArguments) }),
        ...(prepareExecutionArguments === undefined
          ? {}
          : { prepareExecutionArguments: this.bindAuthority(prepareExecutionArguments) }),
        ...(renderCall === undefined ? {} : { renderCall: this.bindAuthority(renderCall) }),
        ...(renderResult === undefined ? {} : { renderResult: this.bindAuthority(renderResult) }),
      },
    };
    this.authorityTools.set(tool, wrapped);
    return wrapped;
  }

  private bindShortcut(shortcut: ExtensionShortcut): ExtensionShortcut {
    const cached = this.authorityShortcuts.get(shortcut);
    if (cached !== undefined) return cached;
    const wrapped = { ...shortcut, handler: this.bindAuthority(shortcut.handler) };
    this.authorityShortcuts.set(shortcut, wrapped);
    return wrapped;
  }

  private bindCommand<TCommand extends RegisteredCommand>(command: TCommand): TCommand {
    const getArgumentCompletions = command.getArgumentCompletions;
    return {
      ...command,
      handler: this.bindUsage("command", command.name, command.handler),
      ...(getArgumentCompletions === undefined
        ? {}
        : { getArgumentCompletions: this.bindAuthority(getArgumentCompletions) }),
    };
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
    for (const { name, config, extensionPath } of this.runtime.pendingProviderRegistrations) {
      try {
        if (providerActions?.registerProvider) {
          providerActions.registerProvider(name, config);
        } else {
          this.modelRegistry.registerProvider(name, config);
        }
      } catch (err) {
        this.emitError({
          extensionPath,
          event: "register_provider",
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      }
    }
    this.runtime.pendingProviderRegistrations = [];
    for (const { provider, extensionPath } of this.runtime.pendingNativeProviderRegistrations) {
      try {
        if (providerActions?.registerNativeProvider) {
          providerActions.registerNativeProvider(provider);
        } else {
          this.modelRegistry.registerProvider(provider);
        }
      } catch (err) {
        this.emitError({
          extensionPath,
          event: "register_provider",
          error: err instanceof Error ? err.message : String(err),
          stack: err instanceof Error ? err.stack : undefined,
        });
      }
    }
    this.runtime.pendingNativeProviderRegistrations = [];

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
      this.reloadHandler = actions.reload;
      this.materializeOptionalPackageHandler = actions.materializeOptionalPackage;
      return;
    }

    this.waitForIdleFn = async () => {};
    this.newSessionHandler = async () => ({ cancelled: false });
    this.forkHandler = async () => ({ cancelled: false });
    this.navigateTreeHandler = async () => ({ cancelled: false });
    this.switchSessionHandler = async () => ({ cancelled: false });
    this.reloadHandler = async () => {};
    this.materializeOptionalPackageHandler = async () => {};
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

  /** Get all registered tools from all extensions (first registration per name wins). */
  getAllRegisteredTools(): RegisteredTool[] {
    const toolsByName = new Map<string, RegisteredTool>();
    for (const ext of this.extensions) {
      for (const tool of ext.tools.values()) {
        if (!toolsByName.has(tool.definition.name)) {
          toolsByName.set(tool.definition.name, this.bindRegisteredTool(tool));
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
        return this.bindRegisteredTool(tool).definition;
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
      if (!this.hasUI()) {
        // oxlint-disable-next-line eslint/no-console -- CLI diagnostic path asserted by extensions-runner tests; no session logger exists here.
        console.warn(message);
      }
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
        extensionShortcuts.set(normalizedKey, this.bindShortcut(shortcut));
      }
    }
    return extensionShortcuts;
  }

  getShortcutDiagnostics(): ResourceDiagnostic[] {
    return this.shortcutDiagnostics;
  }

  invalidate(
    message = "This extension ctx is stale after session replacement or reload. Do not use a captured extension API or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
  ): void {
    if (!this.staleMessage) {
      this.staleMessage = message;
      this.runtime.invalidate(message);
    }
  }

  authorizeToolCall(request: AuthorityRequest): Promise<AuthorityDecision> {
    return this.runtime.toolAuthority.authorize(request);
  }

  resetAuthoritySession(): void {
    this.runtime.toolAuthority.resetSession();
  }

  private assertActive(): void {
    if (this.staleMessage) {
      throw new Error(this.staleMessage);
    }
  }

  onError(listener: ExtensionErrorListener): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  /** Bind the package-owned interactive HUD without registering an extension. */
  setCoreStatuslineLiveHooks(hooks: StatuslineLiveHooks | undefined): void {
    this.coreStatuslineLiveHooks = hooks;
  }

  /** Report a core statusline hook's throw/rejection the same way an
   *  extension handler's is reported, instead of leaving it unhandled. */
  private reportCoreStatuslineHookFailure(eventType: string, error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    const stack = error instanceof Error ? error.stack : undefined;
    this.emitError({ extensionPath: "core-statusline", event: eventType, error: message, stack });
  }

  /** Fire-and-forget a core statusline hook, catching both a synchronous
   *  throw and an async rejection so neither is dropped silently. */
  private fireCoreStatuslineHook(eventType: string, run: () => Promise<void> | void): void {
    try {
      const result = run();
      if (result instanceof Promise) {
        void result.catch((error: unknown) =>
          this.reportCoreStatuslineHookFailure(eventType, error),
        );
      }
    } catch (error) {
      this.reportCoreStatuslineHookFailure(eventType, error);
    }
  }

  private async emitCoreStatuslineHook(
    event: RunnerEmitEvent,
    context: ExtensionContext,
  ): Promise<void> {
    const hooks = this.coreStatuslineLiveHooks;
    if (hooks === undefined) return;
    switch (event.type) {
      case "session_start":
        await hooks.sessionStart(event, context);
        return;
      case "session_shutdown":
        this.fireCoreStatuslineHook(event.type, () => hooks.sessionShutdown(event, context));
        return;
      case "agent_start":
        this.fireCoreStatuslineHook(event.type, () => hooks.agentStart(event, context));
        return;
      case "turn_start":
        this.fireCoreStatuslineHook(event.type, () => hooks.turnStart(event, context));
        return;
      case "message_start":
        this.fireCoreStatuslineHook(event.type, () => hooks.messageStart(event, context));
        return;
      case "message_update":
        this.fireCoreStatuslineHook(event.type, () => hooks.messageUpdate(event, context));
        return;
      case "tool_execution_start":
        this.fireCoreStatuslineHook(event.type, () => hooks.toolExecutionStart(event, context));
        return;
      case "tool_execution_end":
        this.fireCoreStatuslineHook(event.type, () => hooks.toolExecutionEnd(event, context));
        return;
      case "turn_end":
        await hooks.turnEnd(event, context);
        return;
      case "model_select":
        await hooks.modelSelect(event, context);
        return;
      case "thinking_level_select":
        this.fireCoreStatuslineHook(event.type, () => hooks.thinkingLevelSelect(event, context));
        return;
      default:
        return;
    }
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
    if (eventType === "session_shutdown" && this.coreStatuslineLiveHooks !== undefined) return true;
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
        return this.bindAuthority(renderer);
      }
    }
    return undefined;
  }

  getEntryRenderer(customType: string): EntryRenderer | undefined {
    for (const ext of this.extensions) {
      const renderer = ext.entryRenderers?.get(customType);
      if (renderer) {
        return this.bindAuthority(renderer);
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
      return this.bindCommand({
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
    this.commandDiagnostics = [];
    return this.resolveRegisteredCommands();
  }

  /** Adapt extension-owned routes to the interactive host's private Settings seam. */
  getSettingsContributions(): readonly SettingsContribution[] {
    const routes: SettingsRouteRegistration[] = [];
    for (const extension of this.extensions) routes.push(...extension.settingsRoutes.values());
    return routes.map((route) => ({
      id: route.id,
      category: route.category,
      label: route.label,
      description: route.description,
      currentValue: route.currentValue(),
      open: () => {
        void route.open(this.createCommandContext()).catch((error: unknown) => {
          this.emitError({
            extensionPath: `settings:${route.id}`,
            event: "settings route",
            error: error instanceof Error ? error.message : String(error),
          });
        });
      },
    }));
  }

  getCommandDiagnostics(): ResourceDiagnostic[] {
    return this.commandDiagnostics;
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
    if (isUserHookEvent(event.type)) await this.emitUserHooks(event.type);
    const ctx = this.createContext();
    await this.emitCoreStatuslineHook(event, ctx);
    let result: SessionBeforeEventResult | undefined;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get(event.type);
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );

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
    const ctx = this.createContext();
    const hooks = this.coreStatuslineLiveHooks;
    if (hooks !== undefined) {
      this.fireCoreStatuslineHook(event.type, () => hooks.messageEnd(event, ctx));
    }
    let currentMessage = event.message;
    let modified = false;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("message_end");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const currentEvent: MessageEndEvent = { ...event, message: currentMessage };
          const handlerResult = (await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(currentEvent, ctx),
          )) as MessageEndEventResult | undefined;
          if (!handlerResult?.message) continue;

          if (handlerResult.message.role !== currentMessage.role) {
            this.emitError({
              extensionPath: ext.path,
              event: "message_end",
              error: "message_end handlers must return a message with the same role",
            });
            continue;
          }

          currentMessage = handlerResult.message;
          modified = true;
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "message_end",
            error: message,
            stack,
          });
        }
      }
    }

    return modified ? currentMessage : undefined;
  }

  async emitToolResult(event: ToolResultEvent): Promise<ToolResultEventResult | undefined> {
    const ctx = this.createContext();
    // Handlers may return an explicit replacement, but must not mutate the
    // tool-owned result before the package finalizer applies its policy.
    const currentEvent: ToolResultEvent = structuredClone(event);
    let modified = false;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("tool_result");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const handlerResult = (await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(currentEvent, ctx),
          )) as ToolResultEventResult | undefined;
          if (!handlerResult) continue;

          if (handlerResult.content !== undefined) {
            currentEvent.content = handlerResult.content;
            modified = true;
          }
          if (handlerResult.details !== undefined) {
            currentEvent.details = handlerResult.details;
            modified = true;
          }
          if (handlerResult.isError !== undefined) {
            currentEvent.isError = handlerResult.isError;
            modified = true;
          }
          if (handlerResult.usage !== undefined) {
            currentEvent.usage = handlerResult.usage;
            modified = true;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "tool_result",
            error: message,
            stack,
          });
        }
      }
    }

    if (!modified) {
      return undefined;
    }

    return {
      content: currentEvent.content,
      details: currentEvent.details,
      isError: currentEvent.isError,
      ...(currentEvent.usage === undefined ? {} : { usage: currentEvent.usage }),
    };
  }

  async emitToolCall(event: ToolCallEvent): Promise<ToolCallEventResult | undefined> {
    const ctx = this.createContext();
    let result: ToolCallEventResult | undefined;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("tool_call");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
          handler(event, ctx),
        );

        if (handlerResult) {
          result = handlerResult as ToolCallEventResult;
          if (result.block) {
            return result;
          }
        }
      }
    }

    return result;
  }

  async emitUserBash(event: UserBashEvent): Promise<UserBashEventResult | undefined> {
    const ctx = this.createContext();

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("user_bash");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (handlerResult) {
            return handlerResult as UserBashEventResult;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "user_bash",
            error: message,
            stack,
          });
        }
      }
    }

    return undefined;
  }

  async emitContext(messages: AgentMessage[]): Promise<AgentMessage[]> {
    const ctx = this.createContext();
    let currentMessages = structuredClone(messages);
    const contextAppends: ContextEventResult["contextAppends"][] = [];

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("context");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: ContextEvent = { type: "context", messages: currentMessages };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );

          if (handlerResult) {
            const result = handlerResult as ContextEventResult;
            if (result.messages) currentMessages = result.messages;
            if (result.contextAppends) contextAppends.push(result.contextAppends);
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "context",
            error: message,
            stack,
          });
        }
      }
    }

    const candidates = contextAppends.flatMap((append) => append ?? []);
    await this.contextAppendCoordinator.reconcile(candidates.map((candidate) => candidate.id));
    const offeredAppends = await this.contextAppendCoordinator.offerAll(candidates);
    const reservations: ContextAppendReservation[] = [];
    const unsettled = new Set<ContextAppendReservation>();
    try {
      for (const offered of offeredAppends) {
        if (!offered.reserved) continue;
        reservations.push(offered.reservation);
        unsettled.add(offered.reservation);
      }
      for (const [index, offered] of offeredAppends.entries()) {
        const required = candidates[index]?.required === true;
        if (!offered.reserved) {
          if (required) throw new Error(`context append refused: ${offered.reason}`);
        }
      }

      const retained = retainContextAppends(reservations, currentMessages);
      for (const reservation of reservations) {
        if (retained.includes(reservation)) continue;
        await this.contextAppendCoordinator.discard(reservation);
        unsettled.delete(reservation);
      }
      const result = sanitizeToolPairs([
        ...retained.map((reservation) => reservation.candidate.content),
        ...currentMessages,
      ]);
      for (const reservation of retained) {
        await this.contextAppendCoordinator.commit(reservation);
        unsettled.delete(reservation);
      }
      return result;
    } catch (error) {
      await Promise.all(
        [...unsettled].map((reservation) => this.contextAppendCoordinator.discard(reservation)),
      );
      throw error;
    }
  }

  async emitBeforeProviderRequest(payload: unknown): Promise<unknown> {
    const ctx = this.createContext();
    let currentPayload = payload;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("before_provider_request");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: BeforeProviderRequestEvent = {
            type: "before_provider_request",
            payload: currentPayload,
          };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          if (handlerResult !== undefined) {
            currentPayload = handlerResult;
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "before_provider_request",
            error: message,
            stack,
          });
        }
      }
    }

    return currentPayload;
  }

  async emitBeforeProviderHeaders(headers: ProviderHeaders): Promise<ProviderHeaders> {
    const ctx = this.createContext();

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("before_provider_headers");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          // Handlers mutate `headers` in place; the return value is ignored.
          const event: BeforeProviderHeadersEvent = {
            type: "before_provider_headers",
            headers,
          };
          await runWithToolAuthority(this.runtime.toolAuthority, () => handler(event, ctx));
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "before_provider_headers",
            error: message,
            stack,
          });
        }
      }
    }

    return headers;
  }

  async emitBeforeAgentStart(
    prompt: string,
    images: ImageContent[] | undefined,
    systemPrompt: string,
    systemPromptOptions: BuildSystemPromptOptions,
  ): Promise<BeforeAgentStartCombinedResult | undefined> {
    let currentSystemPrompt = systemPrompt;
    const ctx = Object.defineProperties(
      {},
      Object.getOwnPropertyDescriptors(this.createContext()),
    ) as ExtensionContext;
    ctx.getSystemPrompt = () => {
      this.assertActive();
      return currentSystemPrompt;
    };
    const messages: NonNullable<BeforeAgentStartEventResult["message"]>[] = [];
    let systemPromptModified = false;

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("before_agent_start");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: BeforeAgentStartEvent = {
            type: "before_agent_start",
            prompt,
            ...(images === undefined ? {} : { images }),
            systemPrompt: currentSystemPrompt,
            systemPromptOptions,
          };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );

          if (handlerResult) {
            const result = handlerResult as BeforeAgentStartEventResult;
            if (result.message) {
              messages.push(result.message);
            }
            if (result.systemPrompt !== undefined) {
              currentSystemPrompt = result.systemPrompt;
              systemPromptModified = true;
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "before_agent_start",
            error: message,
            stack,
          });
        }
      }
    }

    if (messages.length > 0 || systemPromptModified) {
      return {
        ...(messages.length > 0 ? { messages } : {}),
        ...(systemPromptModified ? { systemPrompt: currentSystemPrompt } : {}),
      };
    }

    return undefined;
  }

  async emitResourcesDiscover(
    cwd: string,
    reason: ResourcesDiscoverEvent["reason"],
  ): Promise<{
    skillPaths: Array<{ path: string; extensionPath: string }>;
    promptPaths: Array<{ path: string; extensionPath: string }>;
    themePaths: Array<{ path: string; extensionPath: string }>;
  }> {
    const ctx = this.createContext();
    const skillPaths: Array<{ path: string; extensionPath: string }> = [];
    const promptPaths: Array<{ path: string; extensionPath: string }> = [];
    const themePaths: Array<{ path: string; extensionPath: string }> = [];

    for (const ext of this.extensions) {
      const handlers = ext.handlers.get("resources_discover");
      if (!handlers || handlers.length === 0) continue;

      for (const handler of handlers) {
        try {
          const event: ResourcesDiscoverEvent = { type: "resources_discover", cwd, reason };
          const handlerResult = await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          );
          const result = handlerResult as ResourcesDiscoverResult | undefined;

          if (result?.skillPaths?.length) {
            skillPaths.push(
              ...result.skillPaths.map((path) => ({ path, extensionPath: ext.path })),
            );
          }
          if (result?.promptPaths?.length) {
            promptPaths.push(
              ...result.promptPaths.map((path) => ({ path, extensionPath: ext.path })),
            );
          }
          if (result?.themePaths?.length) {
            themePaths.push(
              ...result.themePaths.map((path) => ({ path, extensionPath: ext.path })),
            );
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const stack = err instanceof Error ? err.stack : undefined;
          this.emitError({
            extensionPath: ext.path,
            event: "resources_discover",
            error: message,
            stack,
          });
        }
      }
    }

    return { skillPaths, promptPaths, themePaths };
  }

  /** Emit input event. Transforms chain, "handled" short-circuits. */
  async emitInput(
    text: string,
    images: ImageContent[] | undefined,
    source: InputSource,
    streamingBehavior?: "steer" | "followUp",
  ): Promise<InputEventResult> {
    await this.emitUserHooks("input");
    const ctx = this.createContext();
    let currentText = text;
    let currentImages = images;

    for (const ext of this.extensions) {
      for (const handler of ext.handlers.get("input") ?? []) {
        try {
          const event: InputEvent = {
            type: "input",
            text: currentText,
            ...(currentImages === undefined ? {} : { images: currentImages }),
            source,
            ...(streamingBehavior === undefined ? {} : { streamingBehavior }),
          };
          const result = (await runWithToolAuthority(this.runtime.toolAuthority, () =>
            handler(event, ctx),
          )) as InputEventResult | undefined;
          if (result?.action === "handled") return result;
          if (result?.action === "transform") {
            currentText = result.text;
            currentImages = result.images ?? currentImages;
          }
        } catch (err) {
          this.emitError({
            extensionPath: ext.path,
            event: "input",
            error: err instanceof Error ? err.message : String(err),
            stack: err instanceof Error ? err.stack : undefined,
          });
        }
      }
    }
    return currentText !== text || currentImages !== images
      ? {
          action: "transform",
          text: currentText,
          ...(currentImages === undefined ? {} : { images: currentImages }),
        }
      : { action: "continue" };
  }
}
