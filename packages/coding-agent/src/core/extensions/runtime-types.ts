/**
 * The host side of an extension once it is loaded: the factory that produces
 * it, the registrations it left behind, and the shared runtime whose action
 * stubs the loader creates and the runner completes.
 */

import type { ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Api, ImageContent, Model, Provider, TextContent } from "@synthryn/sypi-ai";
import type { KeyId } from "@synthryn/sypi-tui";
import type { ContextRuntimeSnapshot } from "../context-runtime-snapshot.ts";
import type { CustomMessage } from "../messages.ts";
import type { RequirementDisclosure } from "../package-manager.ts";
import type { SessionManager } from "../session-manager.ts";
import type { SlashCommandInfo } from "../slash-commands.ts";
import type { SourceInfo } from "../source-info.ts";
import type { BuildSystemPromptOptions } from "../system-prompt.ts";
import type { ToolAuthority } from "../tool-authority.ts";
import type { ExtensionAPI } from "./api-types.ts";
import type { CheapQueryHost, ExtensionOAuthHost, ProviderAuthHost } from "./auth-types.ts";
import type {
  CompactOptions,
  ContextUsage,
  ExtensionContext,
  ReplacedSessionContext,
} from "./context-types.ts";
import type { ProviderConfig } from "./provider-types.ts";
import type {
  EntryRenderer,
  MessageRenderer,
  RegisteredCommand,
  SettingsRowRegistration,
  SettingsRouteRegistration,
  SettingsTabRegistration,
} from "./registration-types.ts";
import type { ToolDefinition, ToolInfo } from "./tool-types.ts";

/** Shown when an extension keeps using a ctx the host has already replaced.
 *  One copy: the runner default, the session dispose call and the loader
 *  pre-bind stub must all say the same thing. */
export const STALE_EXTENSION_CONTEXT_MESSAGE =
  "This extension ctx is stale after session replacement or reload. Do not use a captured extension API or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), ctx.changeDirectory(), or ctx.reload(). For newSession, fork, switchSession, and changeDirectory, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().";
/** Extension factory function type. Supports both sync and async initialization. */
export type ExtensionFactory = (api: ExtensionAPI) => void | Promise<void>;

export type InlineExtension =
  | ExtensionFactory
  | {
      /** Display name shown as `<inline:name>` in the startup Extensions list. */
      name: string;
      factory: ExtensionFactory;
      /** Omit this extension from the startup Extensions list. */
      hidden?: boolean;
    };

export interface RegisteredTool {
  definition: ToolDefinition;
  sourceInfo: SourceInfo;
}

export interface ExtensionFlag {
  name: string;
  description?: string;
  type: "boolean" | "string";
  default?: boolean | string;
  extensionPath: string;
}

export interface ExtensionShortcut {
  shortcut: KeyId;
  description?: string;
  handler: (ctx: ExtensionContext) => Promise<void> | void;
  extensionPath: string;
}

type HandlerFn = (...args: unknown[]) => Promise<unknown>;

export type SendMessageHandler = <T = unknown>(
  message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
  options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
) => void;

export type SendUserMessageHandler = (
  content: string | (TextContent | ImageContent)[],
  options?: { deliverAs?: "steer" | "followUp" },
) => void;

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- T types the custom payload; extension callers pass explicit type arguments.
export type AppendEntryHandler = <T = unknown>(customType: string, data?: T) => void;

export type SetSessionNameHandler = (name: string) => void;

export type GetSessionNameHandler = () => string | undefined;

export type GetActiveToolsHandler = () => string[];

export type GetAllToolsHandler = () => ToolInfo[];

export type GetCommandsHandler = () => SlashCommandInfo[];

export type SetActiveToolsHandler = (toolNames: string[]) => void;

export type RefreshToolsHandler = () => void;

export type SetModelHandler = (model: Model<Api>) => Promise<boolean>;

export type GetThinkingLevelHandler = () => ThinkingLevel;

export type SetThinkingLevelHandler = (level: ThinkingLevel) => void;

export type SetLabelHandler = (entryId: string, label: string | undefined) => void;

/**
 * Shared state created by loader, used during registration and runtime.
 * Contains flag values (defaults set during registration, CLI values set after).
 */
export interface ExtensionRuntimeState {
  /** Tool-call authority owned by this runtime. */
  readonly toolAuthority: ToolAuthority;
  /** Host-owned profile projection available while extension factories register behavior. */
  readonly readRegistrationScopedSettings: (
    name: string,
  ) => Readonly<Record<string, unknown>> | undefined;
  flagValues: Map<string, boolean | string>;
  /** Legacy provider-config registrations queued during extension loading, processed when runner binds. */
  pendingProviderRegistrations: Array<{
    name: string;
    config: ProviderConfig;
    extensionPath: string;
  }>;
  /** Native sypi-ai provider registrations queued during extension loading, processed when runner binds. */
  pendingNativeProviderRegistrations: Array<{ provider: Provider; extensionPath: string }>;
  /** Throws when this extension instance is stale after runtime replacement. */
  assertActive: () => void;
  /** Marks this extension instance as stale after runtime replacement or reload. */
  invalidate: (message?: string) => void;
  /**
   * Register or unregister a provider.
   *
   * Before bindCore(): queues registrations / removes from queue.
   * After bindCore(): calls ModelRegistry directly for immediate effect.
   */
  registerProvider: (name: string, config: ProviderConfig, extensionPath?: string) => void;
  registerNativeProvider: (provider: Provider, extensionPath?: string) => void;
  unregisterProvider: (name: string, extensionPath?: string) => void;
}

/**
 * Action implementations for api.* API methods.
 * Provided to runner.initialize(), copied into the shared runtime.
 */
export interface ExtensionActions {
  sendMessage: SendMessageHandler;
  sendUserMessage: SendUserMessageHandler;
  appendEntry: AppendEntryHandler;
  setSessionName: SetSessionNameHandler;
  getSessionName: GetSessionNameHandler;
  setLabel: SetLabelHandler;
  getActiveTools: GetActiveToolsHandler;
  getAllTools: GetAllToolsHandler;
  setActiveTools: SetActiveToolsHandler;
  refreshTools: RefreshToolsHandler;
  getCommands: GetCommandsHandler;
  setModel: SetModelHandler;
  getThinkingLevel: GetThinkingLevelHandler;
  setThinkingLevel: SetThinkingLevelHandler;
}

/**
 * Actions for ExtensionContext (ctx.* in event handlers).
 * Required by all modes.
 */
export interface ExtensionContextActions {
  getModel: () => Model<Api> | undefined;
  isIdle: () => boolean;
  isProjectTrusted: () => boolean;
  getSignal: () => AbortSignal | undefined;
  abort: () => void;
  hasPendingMessages: () => boolean;
  subscribeQueueUpdates?: (
    listener: (event: { steering: readonly string[]; followUp: readonly string[] }) => void,
  ) => () => void;
  rewindConversation?: (targetId: string) => Promise<{ cancelled: boolean }>;
  shutdown: () => void;
  getContextUsage: () => ContextUsage | undefined;
  compact: (options?: CompactOptions) => void;
  getSystemPrompt: () => string;
  getContextRuntimeSnapshot?: () => ContextRuntimeSnapshot | undefined;
  getSystemPromptOptions?: () => BuildSystemPromptOptions;
  /** Host-owned injection seam for provider authentication. */
  providerAuth?: ProviderAuthHost;
  /** Host-owned injection seam for extension OAuth operations. */
  oauth?: ExtensionOAuthHost;
  /** Host-owned injection seam for bounded background queries. */
  cheapQuery?: CheapQueryHost;
}

/**
 * Actions for ExtensionCommandContext (ctx.* in command handlers).
 * Only needed for interactive mode where extension commands are invokable.
 */
export interface ExtensionCommandContextActions {
  waitForIdle: () => Promise<void>;
  newSession: (options?: {
    parentSession?: string;
    setup?: (sessionManager: SessionManager) => Promise<void>;
    withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
  }) => Promise<{ cancelled: boolean }>;
  fork: (
    entryId: string,
    options?: {
      position?: "before" | "at";
      withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
    },
  ) => Promise<{ cancelled: boolean }>;
  navigateTree: (
    targetId: string,
    options?: {
      summarize?: boolean;
      customInstructions?: string;
      replaceInstructions?: boolean;
      label?: string;
    },
  ) => Promise<{ cancelled: boolean }>;
  switchSession: (
    sessionPath: string,
    options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
  ) => Promise<{ cancelled: boolean }>;
  changeDirectory: (
    cwd: string,
    options?: { withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
  ) => Promise<void>;
  reload: () => Promise<void>;
  materializeOptionalPackage: (receipt: RequirementDisclosure) => Promise<void>;
}

/**
 * Full runtime = state + actions.
 * Created by loader with throwing action stubs, completed by runner.initialize().
 */
export interface ExtensionRuntime extends ExtensionRuntimeState, ExtensionActions {}

/** Loaded extension with all registered items. */
export interface Extension {
  path: string;
  resolvedPath: string;
  hidden?: boolean;
  sourceInfo: SourceInfo;
  handlers: Map<string, HandlerFn[]>;
  tools: Map<string, RegisteredTool>;
  messageRenderers: Map<string, MessageRenderer>;
  entryRenderers?: Map<string, EntryRenderer>;
  commands: Map<string, RegisteredCommand>;
  settingsRoutes: Map<string, SettingsRouteRegistration>;
  settingsTabs?: Map<string, SettingsTabRegistration>;
  settingsRows?: Map<string, SettingsRowRegistration>;
  flags: Map<string, ExtensionFlag>;
  shortcuts: Map<KeyId, ExtensionShortcut>;
}

/** Result of loading extensions. */
export interface LoadExtensionsResult {
  extensions: Extension[];
  errors: Array<{ path: string; error: string }>;
  /** Shared runtime - actions are throwing stubs until runner.initialize() */
  runtime: ExtensionRuntime;
}

export interface ExtensionError {
  extensionPath: string;
  event: string;
  error: string;
  stack?: string;
}
