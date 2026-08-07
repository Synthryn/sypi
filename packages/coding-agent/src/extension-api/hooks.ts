/**
 * Hook payloads, results, and type guards for the event surface an extension
 * subscribes to with `api.on(event, handler)`, plus the context objects passed
 * to event handlers and command handlers.
 */

/** Context passed to extension event handlers. */
export type {
  ExtensionContext,
  ExtensionCommandContext,
  ReplacedSessionContext,
} from "../core/extensions/types.ts";
/** Context usage for the active model. */
export type { ContextUsage } from "../core/extensions/types.ts";
/** Compaction options for ctx.compact(). */
export type { CompactOptions } from "../core/extensions/types.ts";
/** Immutable provider-bound context captured for the active request. */
export type { ContextRuntimeSnapshot } from "../core/context-runtime-snapshot.ts";

// ── startup and resource events ──

/** Fired when project trust is decided; the handler may steer the decision. */
export type {
  ProjectTrustEvent,
  ProjectTrustEventDecision,
  ProjectTrustEventResult,
  ProjectTrustContext,
  ProjectTrustHandler,
} from "../core/extensions/types.ts";
/** Fired after session start so extensions can add resource paths. */
export type { ResourcesDiscoverEvent, ResourcesDiscoverResult } from "../core/extensions/types.ts";

// ── session lifecycle events ──

/** Session lifecycle event payloads and the discriminated SessionEvent union. */
export type {
  SessionStartEvent,
  SessionInfoChangedEvent,
  SessionBeforeSwitchEvent,
  SessionBeforeForkEvent,
  SessionBeforeCompactEvent,
  SessionCompactEvent,
  SessionShutdownEvent,
  SessionBeforeTreeEvent,
  SessionTreeEvent,
  SessionEvent,
  TreePreparation,
} from "../core/extensions/types.ts";

// ── agent and turn events ──

/** Pre-LLM-call context hook; handlers may modify the messages. */
export type { ContextEvent } from "../core/extensions/types.ts";
/** Provider request/response hooks: payload replacement and header injection. */
export type {
  BeforeProviderRequestEvent,
  BeforeProviderHeadersEvent,
  AfterProviderResponseEvent,
} from "../core/extensions/types.ts";
/** Agent-loop boundary events: start, end, and settled. */
export type {
  BeforeAgentStartEvent,
  AgentStartEvent,
  AgentEndEvent,
  AgentSettledEvent,
} from "../core/extensions/types.ts";
/** Turn boundary events with the turn index and final message. */
export type { TurnStartEvent, TurnEndEvent } from "../core/extensions/types.ts";
/** Message streaming lifecycle: start, token-by-token update, end. */
export type {
  MessageStartEvent,
  MessageUpdateEvent,
  MessageEndEvent,
} from "../core/extensions/types.ts";
/** Tool execution lifecycle: start, streaming update, end. */
export type {
  ToolExecutionStartEvent,
  ToolExecutionUpdateEvent,
  ToolExecutionEndEvent,
} from "../core/extensions/types.ts";

// ── model, thinking, bash, and input events ──

/** Fired when a new model or thinking level is selected. */
export type {
  ModelSelectEvent,
  ModelSelectSource,
  ThinkingLevelSelectEvent,
} from "../core/extensions/types.ts";
/** Fired when the user executes a bash command via ! or !! prefix. */
export type { UserBashEvent } from "../core/extensions/types.ts";
/** Fired when user input is received, before agent processing. */
export type { InputEvent, InputEventResult, InputSource } from "../core/extensions/types.ts";

// ── tool call and result events ──

/** Per-tool tool_call payloads and the discriminated ToolCallEvent union. */
export type {
  ToolCallEvent,
  BashToolCallEvent,
  ReadToolCallEvent,
  EditToolCallEvent,
  WriteToolCallEvent,
  GrepToolCallEvent,
  FindToolCallEvent,
  LsToolCallEvent,
  CustomToolCallEvent,
} from "../core/extensions/types.ts";
/** Per-tool tool_result payloads and the discriminated ToolResultEvent union. */
export type {
  ToolResultEvent,
  BashToolResultEvent,
  ReadToolResultEvent,
  EditToolResultEvent,
  WriteToolResultEvent,
  GrepToolResultEvent,
  FindToolResultEvent,
  LsToolResultEvent,
  CustomToolResultEvent,
} from "../core/extensions/types.ts";
/** Union of every event type an extension can subscribe to. */
export type { ExtensionEvent } from "../core/extensions/types.ts";

// ── event results ──

/** Results an event handler may return to steer the host. */
export type {
  ContextEventResult,
  BeforeProviderRequestEventResult,
  ToolCallEventResult,
  UserBashEventResult,
  ToolResultEventResult,
  MessageEndEventResult,
  BeforeAgentStartEventResult,
  SessionBeforeSwitchResult,
  SessionBeforeForkResult,
  SessionBeforeCompactResult,
  SessionBeforeTreeResult,
} from "../core/extensions/types.ts";

// ── type guards ──

/** Narrow a ToolResultEvent by tool name. */
export {
  isBashToolResult,
  isReadToolResult,
  isEditToolResult,
  isWriteToolResult,
  isGrepToolResult,
  isFindToolResult,
  isLsToolResult,
} from "../core/extensions/types.ts";
/** Narrow a ToolCallEvent by tool name, with explicit types for custom tools. */
export { isToolCallEventType } from "../core/extensions/types.ts";
