/**
 * Extension system types.
 *
 * Extensions are TypeScript modules that can:
 * - Subscribe to agent lifecycle events
 * - Register LLM-callable tools
 * - Register commands, keyboard shortcuts, and CLI flags
 * - Interact with the user via UI primitives
 *
 * The declarations live in sibling modules named for what they own; this file
 * is the single import path for all of them and owns the event union that
 * spans them.
 */

import type { ImageContent } from "@synthryn/sypi-ai";
import type {
  AfterProviderResponseEvent,
  AgentEndEvent,
  AgentSettledEvent,
  AgentStartEvent,
  BeforeAgentStartEvent,
  BeforeProviderHeadersEvent,
  BeforeProviderRequestEvent,
  ContextEvent,
  MessageEndEvent,
  MessageStartEvent,
  MessageUpdateEvent,
  ModelSelectEvent,
  ThinkingLevelSelectEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  ToolExecutionUpdateEvent,
  TurnEndEvent,
  TurnStartEvent,
  UserBashEvent,
} from "./agent-event-types.ts";
import type {
  ProjectTrustEvent,
  ResourcesDiscoverEvent,
  SessionEvent,
} from "./session-event-types.ts";
import type { ToolCallEvent, ToolResultEvent } from "./tool-event-types.ts";

export type {
  AgentToolResult,
  AgentToolUpdateCallback,
  ToolExecutionMode,
} from "@synthryn/sypi-agent-core";
export type { ExecOptions, ExecResult } from "../exec.ts";
export type { AppKeybinding, KeybindingsManager } from "../keybindings.ts";
export type { BuildSystemPromptOptions } from "../system-prompt.ts";

export type {
  AfterProviderResponseEvent,
  AgentEndEvent,
  AgentSettledEvent,
  AgentStartEvent,
  BeforeAgentStartEvent,
  BeforeProviderHeadersEvent,
  BeforeProviderRequestEvent,
  ContextEvent,
  MessageEndEvent,
  MessageStartEvent,
  MessageUpdateEvent,
  ModelSelectEvent,
  ModelSelectSource,
  ThinkingLevelSelectEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  ToolExecutionUpdateEvent,
  TurnEndEvent,
  TurnStartEvent,
  UserBashEvent,
} from "./agent-event-types.ts";
export type { ExtensionAPI, ExtensionHandler } from "./api-types.ts";
export type {
  CheapQueryHost,
  CheapQueryRequest,
  CheapQueryResult,
  CheapQueryUnavailableReason,
  ExtensionCredentialHost,
  ExtensionOAuthDeviceCode,
  ExtensionOAuthHost,
  ExtensionOAuthTokens,
  ProviderAuthCatalogEntry,
  ProviderAuthHost,
  ProviderAuthMethod,
  ProviderAuthRequest,
  ProviderAuthResult,
  ProviderAuthStatus,
} from "./auth-types.ts";
export type {
  CompactOptions,
  ContextUsage,
  ExtensionCommandContext,
  ExtensionContext,
  ExtensionMode,
  ReplacedSessionContext,
} from "./context-types.ts";
export type {
  BeforeAgentStartEventResult,
  BeforeProviderRequestEventResult,
  ContextEventResult,
  MessageEndEventResult,
  SessionBeforeCompactResult,
  SessionBeforeForkResult,
  SessionBeforeSwitchResult,
  SessionBeforeTreeResult,
  ToolCallEventResult,
  ToolResultEventResult,
  UserBashEventResult,
} from "./event-result-types.ts";
export type { ProviderConfig, ProviderModelConfig } from "./provider-types.ts";
export type {
  EntryRenderer,
  EntryRenderOptions,
  MessageRenderer,
  MessageRenderOptions,
  RegisteredCommand,
  ResolvedCommand,
  SettingsRouteRegistration,
} from "./registration-types.ts";
export type {
  AppendEntryHandler,
  Extension,
  ExtensionActions,
  ExtensionCommandContextActions,
  ExtensionContextActions,
  ExtensionError,
  ExtensionFactory,
  ExtensionFlag,
  ExtensionRuntime,
  ExtensionRuntimeState,
  ExtensionShortcut,
  GetActiveToolsHandler,
  GetAllToolsHandler,
  GetCommandsHandler,
  GetSessionNameHandler,
  GetThinkingLevelHandler,
  InlineExtension,
  LoadExtensionsResult,
  RefreshToolsHandler,
  RegisteredTool,
  SendMessageHandler,
  SendUserMessageHandler,
  SetActiveToolsHandler,
  SetLabelHandler,
  SetModelHandler,
  SetSessionNameHandler,
  SetThinkingLevelHandler,
} from "./runtime-types.ts";
export type {
  ProjectTrustContext,
  ProjectTrustEvent,
  ProjectTrustEventDecision,
  ProjectTrustEventResult,
  ProjectTrustHandler,
  ResourcesDiscoverEvent,
  ResourcesDiscoverResult,
  SessionBeforeCompactEvent,
  SessionBeforeForkEvent,
  SessionBeforeSwitchEvent,
  SessionBeforeTreeEvent,
  SessionCompactEvent,
  SessionEvent,
  SessionInfoChangedEvent,
  SessionShutdownEvent,
  SessionStartEvent,
  SessionTreeEvent,
  TreePreparation,
} from "./session-event-types.ts";
export type {
  BashToolCallEvent,
  BashToolResultEvent,
  CustomToolCallEvent,
  CustomToolResultEvent,
  EditToolCallEvent,
  EditToolResultEvent,
  FindToolCallEvent,
  FindToolResultEvent,
  GrepToolCallEvent,
  GrepToolResultEvent,
  LsToolCallEvent,
  LsToolResultEvent,
  ReadToolCallEvent,
  ReadToolResultEvent,
  ToolCallEvent,
  ToolResultEvent,
  WriteToolCallEvent,
  WriteToolResultEvent,
} from "./tool-event-types.ts";
export {
  isBashToolResult,
  isEditToolResult,
  isFindToolResult,
  isGrepToolResult,
  isLsToolResult,
  isReadToolResult,
  isToolCallEventType,
  isWriteToolResult,
} from "./tool-event-types.ts";
export type {
  ToolDefinition,
  ToolInfo,
  ToolRenderContext,
  ToolRenderer,
  ToolRenderResultOptions,
} from "./tool-types.ts";
export { defineTool } from "./tool-types.ts";
export type {
  AutocompleteProviderFactory,
  EditorFactory,
  ExtensionBoardOptions,
  ExtensionUIContext,
  ExtensionUIDialogOptions,
  ExtensionWidgetOptions,
  TerminalInputHandler,
  WidgetPlacement,
  WorkingIndicatorOptions,
} from "./ui-types.ts";

// ============================================================================
// Input Events
// ============================================================================

// The input seam is declared here rather than beside the other event results:
// the enforcement-gate roster records this file as the site that *defines* the
// "handled" shape rather than one that refuses with it
// (tooling/enforcement-gates.ts, DECLARED_NON_GATES).

/** Source of user input */
export type InputSource = "interactive" | "rpc" | "extension";

/** Fired when user input is received, before agent processing */
export interface InputEvent {
  type: "input";
  /** The input text */
  text: string;
  /** Attached images, if any */
  images?: ImageContent[];
  /** Where the input came from */
  source: InputSource;
  /** How the input will be delivered during streaming, or undefined when idle */
  streamingBehavior?: "steer" | "followUp";
}

/** Result from input event handler */
export type InputEventResult =
  | { action: "continue" }
  | { action: "transform"; text: string; images?: ImageContent[] }
  | { action: "handled" };

// ============================================================================
// Event Union
// ============================================================================

/** Union of all event types */
export type ExtensionEvent =
  | ProjectTrustEvent
  | ResourcesDiscoverEvent
  | SessionEvent
  | ContextEvent
  | BeforeProviderRequestEvent
  | BeforeProviderHeadersEvent
  | AfterProviderResponseEvent
  | BeforeAgentStartEvent
  | AgentStartEvent
  | AgentEndEvent
  | AgentSettledEvent
  | TurnStartEvent
  | TurnEndEvent
  | MessageStartEvent
  | MessageUpdateEvent
  | MessageEndEvent
  | ToolExecutionStartEvent
  | ToolExecutionUpdateEvent
  | ToolExecutionEndEvent
  | ModelSelectEvent
  | ThinkingLevelSelectEvent
  | UserBashEvent
  | InputEvent
  | ToolCallEvent
  | ToolResultEvent;
