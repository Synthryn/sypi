import type {
  AgentStartEvent,
  ExtensionAPI,
  ExtensionContext,
  MessageEndEvent,
  MessageStartEvent,
  MessageUpdateEvent,
  ModelSelectEvent,
  SessionShutdownEvent,
  SessionStartEvent,
  ThinkingLevelSelectEvent,
  ToolExecutionEndEvent,
  ToolExecutionStartEvent,
  TurnEndEvent,
  TurnStartEvent,
} from "./extensions/types.ts";

type StatuslineHook<Event> = (event: Event, context: ExtensionContext) => Promise<void> | void;

/**
 * Package-owned registration boundary for the live status HUD. The renderer
 * stays replaceable, while lifecycle subscription order remains one core-owned
 * chain rather than an extension-local collection of hooks.
 */
export interface StatuslineLiveHooks {
  readonly sessionStart: StatuslineHook<SessionStartEvent>;
  readonly sessionShutdown: StatuslineHook<SessionShutdownEvent>;
  readonly agentStart: StatuslineHook<AgentStartEvent>;
  readonly turnStart: StatuslineHook<TurnStartEvent>;
  readonly messageStart: StatuslineHook<MessageStartEvent>;
  readonly messageEnd: StatuslineHook<MessageEndEvent>;
  readonly messageUpdate: StatuslineHook<MessageUpdateEvent>;
  readonly toolExecutionStart: StatuslineHook<ToolExecutionStartEvent>;
  readonly toolExecutionEnd: StatuslineHook<ToolExecutionEndEvent>;
  readonly turnEnd: StatuslineHook<TurnEndEvent>;
  readonly modelSelect: StatuslineHook<ModelSelectEvent>;
  readonly thinkingLevelSelect: StatuslineHook<ThinkingLevelSelectEvent>;
  /** Re-resolve the profile's statusline block and repaint (settings edits). */
  readonly refreshSettings?: () => void;
}

/** Register the ordered live session event chain used by the terminal HUD. */
export function registerStatuslineLiveHooks(api: ExtensionAPI, hooks: StatuslineLiveHooks): void {
  api.on("session_start", hooks.sessionStart);
  api.on("session_shutdown", hooks.sessionShutdown);
  api.on("agent_start", hooks.agentStart);
  api.on("turn_start", hooks.turnStart);
  api.on("message_start", hooks.messageStart);
  api.on("message_end", hooks.messageEnd);
  api.on("message_update", hooks.messageUpdate);
  api.on("tool_execution_start", hooks.toolExecutionStart);
  api.on("tool_execution_end", hooks.toolExecutionEnd);
  api.on("turn_end", hooks.turnEnd);
  api.on("model_select", hooks.modelSelect);
  api.on("thinking_level_select", hooks.thinkingLevelSelect);
}
