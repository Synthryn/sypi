/**
 * Events raised while the agent runs: provider request and response seams,
 * the agent loop and its turns, message streaming, tool execution progress,
 * model and thinking-level selection, and user-run bash.
 */

import type { AgentMessage, ThinkingLevel } from "@synthryn/sypi-agent-core";
import type {
  Api,
  AssistantMessageEvent,
  ImageContent,
  Model,
  ProviderHeaders,
  ToolResultMessage,
} from "@synthryn/sypi-ai";
import type { BuildSystemPromptOptions } from "../system-prompt.ts";

/** Fired before each LLM call. Can modify messages. */
export interface ContextEvent {
  type: "context";
  messages: AgentMessage[];
}

/** Fired before a provider request is sent. Can replace the payload. */
export interface BeforeProviderRequestEvent {
  type: "before_provider_request";
  payload: unknown;
}

/**
 * Fired after request headers are assembled, before the provider HTTP call.
 * Handlers mutate `headers` in place (e.g. to inject tracing/session headers);
 * the return value is ignored. A `null` value deletes that header.
 */
export interface BeforeProviderHeadersEvent {
  type: "before_provider_headers";
  headers: ProviderHeaders;
}

/** Fired after a provider response is received and before the response stream is consumed. */
export interface AfterProviderResponseEvent {
  type: "after_provider_response";
  status: number;
  headers: Record<string, string>;
}

/** Fired after user submits prompt but before agent loop. */
export interface BeforeAgentStartEvent {
  type: "before_agent_start";
  /** The raw user prompt text (after expansion). */
  prompt: string;
  /** Images attached to the user prompt, if any. */
  images?: ImageContent[];
  /** The fully assembled system prompt string. */
  systemPrompt: string;
  /** Structured options used to build the system prompt. Extensions can inspect this to understand what SyPi loaded without re-discovering resources. */
  systemPromptOptions: BuildSystemPromptOptions;
}

/** Fired when an agent loop starts */
export interface AgentStartEvent {
  type: "agent_start";
}

/** Fired when an agent loop ends */
export interface AgentEndEvent {
  type: "agent_end";
  messages: AgentMessage[];
}

/** Fired after an agent run has fully settled and no automatic retry, compaction, or queued continuation will run. */
export interface AgentSettledEvent {
  type: "agent_settled";
}

/** Fired at the start of each turn */
export interface TurnStartEvent {
  type: "turn_start";
  turnIndex: number;
  timestamp: number;
}

/** Fired at the end of each turn */
export interface TurnEndEvent {
  type: "turn_end";
  turnIndex: number;
  message: AgentMessage;
  toolResults: ToolResultMessage[];
}

/** Fired when a message starts (user, assistant, or toolResult) */
export interface MessageStartEvent {
  type: "message_start";
  message: AgentMessage;
}

/** Fired during assistant message streaming with token-by-token updates */
export interface MessageUpdateEvent {
  type: "message_update";
  message: AgentMessage;
  assistantMessageEvent: AssistantMessageEvent;
}

/** Fired when a message ends */
export interface MessageEndEvent {
  type: "message_end";
  message: AgentMessage;
}

/** Fired when a tool starts executing */
export interface ToolExecutionStartEvent {
  type: "tool_execution_start";
  toolCallId: string;
  toolName: string;
  args: unknown;
}

/** Fired during tool execution with partial/streaming output */
export interface ToolExecutionUpdateEvent {
  type: "tool_execution_update";
  toolCallId: string;
  toolName: string;
  args: unknown;
  partialResult: unknown;
}

/** Fired when a tool finishes executing */
export interface ToolExecutionEndEvent {
  type: "tool_execution_end";
  toolCallId: string;
  toolName: string;
  result: unknown;
  isError: boolean;
}

export type ModelSelectSource = "set" | "cycle" | "restore" | "failover";

/** Fired when a new model is selected */
export interface ModelSelectEvent {
  type: "model_select";
  model: Model<Api>;
  previousModel: Model<Api> | undefined;
  source: ModelSelectSource;
}

/** Fired when a new thinking level is selected */
export interface ThinkingLevelSelectEvent {
  type: "thinking_level_select";
  level: ThinkingLevel;
  previousLevel: ThinkingLevel;
}

/** Fired when user executes a bash command via ! or !! prefix */
export interface UserBashEvent {
  type: "user_bash";
  /** The command to execute */
  command: string;
  /** True if !! prefix was used (excluded from LLM context) */
  excludeFromContext: boolean;
  /** Current working directory */
  cwd: string;
}
