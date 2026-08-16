/**
 * RPC protocol types for headless operation.
 *
 * Commands are sent as JSON lines on stdin.
 * Responses and events are emitted as JSON lines on stdout.
 */

import type { AgentMessage, ThinkingLevel } from "@synthryn/sypi-agent-core";
import type { Api, ImageContent, Model } from "@synthryn/sypi-ai";
import { type TProperties, type TSchema, Type } from "typebox";
import { Check, Errors } from "typebox/value";
import type { AgentSessionEvent, SessionStats } from "../../core/agent-session.ts";
import type { BashResult } from "../../core/bash-executor.ts";
import type { CompactionResult } from "../../core/compaction/index.ts";
import type { SessionEntry, SessionTreeNode } from "../../core/session-manager.ts";
import type { SourceInfo } from "../../core/source-info.ts";

// ============================================================================
// RPC Commands (stdin)
// ============================================================================

export type RpcCommand =
  // Prompting
  | {
      id?: string;
      type: "prompt";
      message: string;
      images?: ImageContent[];
      streamingBehavior?: "steer" | "followUp";
    }
  | { id?: string; type: "steer"; message: string; images?: ImageContent[] }
  | { id?: string; type: "follow_up"; message: string; images?: ImageContent[] }
  | { id?: string; type: "abort" }
  | { id?: string; type: "new_session"; parentSession?: string }

  // State
  | { id?: string; type: "get_state" }

  // Model
  | { id?: string; type: "set_model"; provider: string; modelId: string }
  | { id?: string; type: "cycle_model" }
  | { id?: string; type: "get_available_models" }

  // Thinking
  | { id?: string; type: "set_thinking_level"; level: ThinkingLevel }
  | { id?: string; type: "cycle_thinking_level" }
  | { id?: string; type: "get_available_thinking_levels" }

  // Queue modes
  | { id?: string; type: "set_steering_mode"; mode: "all" | "one-at-a-time" }
  | { id?: string; type: "set_follow_up_mode"; mode: "all" | "one-at-a-time" }

  // Compaction
  | { id?: string; type: "compact"; customInstructions?: string }
  | { id?: string; type: "set_auto_compaction"; enabled: boolean }

  // Retry
  | { id?: string; type: "set_auto_retry"; enabled: boolean }
  | { id?: string; type: "abort_retry" }

  // Bash
  | { id?: string; type: "bash"; command: string; excludeFromContext?: boolean }
  | { id?: string; type: "abort_bash" }

  // Session
  | { id?: string; type: "get_session_stats" }
  | { id?: string; type: "export_html"; outputPath?: string }
  | { id?: string; type: "switch_session"; sessionPath: string }
  | { id?: string; type: "fork"; entryId: string }
  | { id?: string; type: "clone" }
  | { id?: string; type: "get_fork_messages" }
  | { id?: string; type: "get_entries"; since?: string }
  | { id?: string; type: "get_tree" }
  | { id?: string; type: "get_last_assistant_text" }
  | { id?: string; type: "set_session_name"; name: string }

  // Messages
  | { id?: string; type: "get_messages" }

  // Commands (available for invocation via prompt)
  | { id?: string; type: "get_commands" };

// ============================================================================
// RPC Slash Command (for get_commands response)
// ============================================================================

/** A command available for invocation via prompt */
export interface RpcSlashCommand {
  /** Command name (without leading slash) */
  name: string;
  /** Human-readable description */
  description?: string;
  /** What kind of command this is */
  source: "extension" | "prompt" | "skill";
  /** Source metadata for the owning resource */
  sourceInfo: SourceInfo;
}

// ============================================================================
// RPC State
// ============================================================================

export interface RpcSessionState {
  model?: Model<Api>;
  thinkingLevel: ThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  steeringMode: "all" | "one-at-a-time";
  followUpMode: "all" | "one-at-a-time";
  sessionFile?: string;
  sessionId: string;
  sessionName?: string;
  autoCompactionEnabled: boolean;
  messageCount: number;
  pendingMessageCount: number;
}

// ============================================================================
// RPC Responses (stdout)
// ============================================================================

// Success responses with data
export type RpcResponse =
  // Prompting (async - events follow)
  | { id?: string; type: "response"; command: "prompt"; success: true }
  | { id?: string; type: "response"; command: "steer"; success: true }
  | { id?: string; type: "response"; command: "follow_up"; success: true }
  | { id?: string; type: "response"; command: "abort"; success: true }
  | {
      id?: string;
      type: "response";
      command: "new_session";
      success: true;
      data: { cancelled: boolean };
    }

  // State
  | { id?: string; type: "response"; command: "get_state"; success: true; data: RpcSessionState }

  // Model
  | {
      id?: string;
      type: "response";
      command: "set_model";
      success: true;
      data: Model<Api>;
    }
  | {
      id?: string;
      type: "response";
      command: "cycle_model";
      success: true;
      data: { model: Model<Api>; thinkingLevel: ThinkingLevel } | null;
    }
  | {
      id?: string;
      type: "response";
      command: "get_available_models";
      success: true;
      data: { models: Model<Api>[] };
    }

  // Thinking
  | { id?: string; type: "response"; command: "set_thinking_level"; success: true }
  | {
      id?: string;
      type: "response";
      command: "cycle_thinking_level";
      success: true;
      data: { level: ThinkingLevel } | null;
    }
  | {
      id?: string;
      type: "response";
      command: "get_available_thinking_levels";
      success: true;
      data: { levels: ThinkingLevel[] };
    }

  // Queue modes
  | { id?: string; type: "response"; command: "set_steering_mode"; success: true }
  | { id?: string; type: "response"; command: "set_follow_up_mode"; success: true }

  // Compaction
  | { id?: string; type: "response"; command: "compact"; success: true; data: CompactionResult }
  | { id?: string; type: "response"; command: "set_auto_compaction"; success: true }

  // Retry
  | { id?: string; type: "response"; command: "set_auto_retry"; success: true }
  | { id?: string; type: "response"; command: "abort_retry"; success: true }

  // Bash
  | { id?: string; type: "response"; command: "bash"; success: true; data: BashResult }
  | { id?: string; type: "response"; command: "abort_bash"; success: true }

  // Session
  | {
      id?: string;
      type: "response";
      command: "get_session_stats";
      success: true;
      data: SessionStats;
    }
  | { id?: string; type: "response"; command: "export_html"; success: true; data: { path: string } }
  | {
      id?: string;
      type: "response";
      command: "switch_session";
      success: true;
      data: { cancelled: boolean };
    }
  | {
      id?: string;
      type: "response";
      command: "fork";
      success: true;
      /** `text` is absent for a cancelled fork and for an entry with no user text. */
      data: { text?: string; cancelled: boolean };
    }
  | { id?: string; type: "response"; command: "clone"; success: true; data: { cancelled: boolean } }
  | {
      id?: string;
      type: "response";
      command: "get_fork_messages";
      success: true;
      data: { messages: Array<{ entryId: string; text: string }> };
    }
  | {
      id?: string;
      type: "response";
      command: "get_entries";
      success: true;
      data: { entries: SessionEntry[]; leafId: string | null };
    }
  | {
      id?: string;
      type: "response";
      command: "get_tree";
      success: true;
      data: { tree: SessionTreeNode[]; leafId: string | null };
    }
  | {
      id?: string;
      type: "response";
      command: "get_last_assistant_text";
      success: true;
      data: { text: string | null };
    }
  | { id?: string; type: "response"; command: "set_session_name"; success: true }

  // Messages
  | {
      id?: string;
      type: "response";
      command: "get_messages";
      success: true;
      data: { messages: AgentMessage[] };
    }

  // Commands
  | {
      id?: string;
      type: "response";
      command: "get_commands";
      success: true;
      data: { commands: RpcSlashCommand[] };
    }

  // Error response (any command can fail)
  | { id?: string; type: "response"; command: string; success: false; error: string };

// ============================================================================
// Extension UI Events (stdout)
// ============================================================================

/** Emitted when an extension needs user input */
export type RpcExtensionUIRequest =
  | {
      type: "extension_ui_request";
      id: string;
      method: "select";
      title: string;
      options: string[];
      timeout?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "confirm";
      title: string;
      message: string;
      timeout?: number;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "input";
      title: string;
      placeholder?: string;
      timeout?: number;
    }
  | { type: "extension_ui_request"; id: string; method: "editor"; title: string; prefill?: string }
  | {
      type: "extension_ui_request";
      id: string;
      method: "notify";
      message: string;
      notifyType?: "info" | "warning" | "error";
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setStatus";
      statusKey: string;
      statusText: string | undefined;
    }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setWidget";
      widgetKey: string;
      widgetLines: string[] | undefined;
      widgetPlacement?: "aboveEditor" | "belowEditor";
    }
  | { type: "extension_ui_request"; id: string; method: "setTitle"; title: string }
  | { type: "extension_ui_request"; id: string; method: "set_editor_text"; text: string }
  | {
      type: "extension_ui_request";
      id: string;
      method: "setWorkingMessage";
      message?: string;
    };

// ============================================================================
// Extension UI Commands (stdin)
// ============================================================================

/** Response to an extension UI request */
export type RpcExtensionUIResponse =
  | { type: "extension_ui_response"; id: string; value: string }
  | { type: "extension_ui_response"; id: string; confirmed: boolean }
  | { type: "extension_ui_response"; id: string; cancelled: true };

// ============================================================================
// Session Events (stdout)
// ============================================================================

/**
 * Compaction lifecycle notifications, streamed on stdout with the other
 * session events. Distinct from the compact/set_auto_compaction responses:
 * they also fire for auto-compaction (threshold/overflow), always carry the
 * reason, and compaction_end carries the result whose tokensBefore and
 * estimatedTokensAfter let a client price the cache reset the rewrite causes.
 */
export type RpcCompactionEvent = Extract<
  AgentSessionEvent,
  { type: "compaction_start" | "compaction_end" }
>;

export type RpcCommandType = RpcCommand["type"];

// ============================================================================
// Stdin frame validation
// ============================================================================

/**
 * Anything may be written to stdin, so a frame is shape-checked against these
 * schemas before it reaches session internals. Unknown properties stay allowed
 * so a newer client can add fields without being rejected.
 *
 * `parseRpcCommand` returns the narrowed value instead of casting it, which
 * makes the compiler prove each schema still matches its `RpcCommand` variant:
 * a field added to (or retyped in) the union without a matching schema change
 * fails the build rather than silently going unvalidated.
 */

const ImageContentSchema = Type.Object({
  type: Type.Literal("image"),
  data: Type.String(),
  mimeType: Type.String(),
});

const ThinkingLevelSchema = Type.Union([
  Type.Literal("off"),
  Type.Literal("minimal"),
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("xhigh"),
  Type.Literal("max"),
]);

const QueueModeSchema = Type.Union([Type.Literal("all"), Type.Literal("one-at-a-time")]);

const MessageProperties = {
  message: Type.String(),
  images: Type.Optional(Type.Array(ImageContentSchema)),
};

function commandSchema<const Kind extends RpcCommandType, Props extends TProperties>(
  kind: Kind,
  properties: Props,
) {
  return Type.Object({
    id: Type.Optional(Type.String()),
    type: Type.Literal(kind),
    ...properties,
  });
}

const RPC_COMMAND_SCHEMAS = {
  prompt: commandSchema("prompt", {
    ...MessageProperties,
    streamingBehavior: Type.Optional(Type.Union([Type.Literal("steer"), Type.Literal("followUp")])),
  }),
  steer: commandSchema("steer", MessageProperties),
  follow_up: commandSchema("follow_up", MessageProperties),
  abort: commandSchema("abort", {}),
  new_session: commandSchema("new_session", { parentSession: Type.Optional(Type.String()) }),
  get_state: commandSchema("get_state", {}),
  set_model: commandSchema("set_model", { provider: Type.String(), modelId: Type.String() }),
  cycle_model: commandSchema("cycle_model", {}),
  get_available_models: commandSchema("get_available_models", {}),
  set_thinking_level: commandSchema("set_thinking_level", { level: ThinkingLevelSchema }),
  cycle_thinking_level: commandSchema("cycle_thinking_level", {}),
  get_available_thinking_levels: commandSchema("get_available_thinking_levels", {}),
  set_steering_mode: commandSchema("set_steering_mode", { mode: QueueModeSchema }),
  set_follow_up_mode: commandSchema("set_follow_up_mode", { mode: QueueModeSchema }),
  compact: commandSchema("compact", { customInstructions: Type.Optional(Type.String()) }),
  set_auto_compaction: commandSchema("set_auto_compaction", { enabled: Type.Boolean() }),
  set_auto_retry: commandSchema("set_auto_retry", { enabled: Type.Boolean() }),
  abort_retry: commandSchema("abort_retry", {}),
  bash: commandSchema("bash", {
    command: Type.String(),
    excludeFromContext: Type.Optional(Type.Boolean()),
  }),
  abort_bash: commandSchema("abort_bash", {}),
  get_session_stats: commandSchema("get_session_stats", {}),
  export_html: commandSchema("export_html", { outputPath: Type.Optional(Type.String()) }),
  switch_session: commandSchema("switch_session", { sessionPath: Type.String() }),
  fork: commandSchema("fork", { entryId: Type.String() }),
  clone: commandSchema("clone", {}),
  get_fork_messages: commandSchema("get_fork_messages", {}),
  get_entries: commandSchema("get_entries", { since: Type.Optional(Type.String()) }),
  get_tree: commandSchema("get_tree", {}),
  get_last_assistant_text: commandSchema("get_last_assistant_text", {}),
  set_session_name: commandSchema("set_session_name", { name: Type.String() }),
  get_messages: commandSchema("get_messages", {}),
  get_commands: commandSchema("get_commands", {}),
} satisfies Record<RpcCommandType, TSchema>;

const RPC_COMMAND_SCHEMA_BY_TYPE = new Map(Object.entries(RPC_COMMAND_SCHEMAS));

const RpcExtensionUIResponseSchema = Type.Union([
  Type.Object({
    type: Type.Literal("extension_ui_response"),
    id: Type.String(),
    value: Type.String(),
  }),
  Type.Object({
    type: Type.Literal("extension_ui_response"),
    id: Type.String(),
    confirmed: Type.Boolean(),
  }),
  Type.Object({
    type: Type.Literal("extension_ui_response"),
    id: Type.String(),
    cancelled: Type.Literal(true),
  }),
]);

/** Command name reported when a frame carries no usable `type`. */
const UNKNOWN_COMMAND = "unknown";

// A hostile frame can fail in unboundedly many places; report enough to fix the
// first problem without letting one line grow without limit.
const MAX_REPORTED_ERRORS = 5;

function describeSchemaErrors(schema: TSchema, value: unknown): string {
  const failures = Errors(schema, value);
  if (failures.length === 0) return "does not match the expected shape";
  return failures
    .slice(0, MAX_REPORTED_ERRORS)
    .map((failure) => {
      const path = failure.instancePath.replace(/^\//, "").replaceAll("/", ".");
      return path === "" ? failure.message : `${path} ${failure.message}`;
    })
    .join("; ");
}

function readStringProperty(value: object, property: string): string | undefined {
  if (!(property in value)) return undefined;
  const read: unknown = Reflect.get(value, property);
  return typeof read === "string" ? read : undefined;
}

// A rejected type is echoed back to the sender, so bound it: a megabyte-long
// `type` must not become a megabyte-long response.
const MAX_ECHOED_TYPE_LENGTH = 60;

function echoType(type: string): string {
  return type.length <= MAX_ECHOED_TYPE_LENGTH
    ? type
    : `${type.slice(0, MAX_ECHOED_TYPE_LENGTH)}...`;
}

/** Anything a client may write to stdin. */
export type RpcClientFrame = RpcCommand | RpcExtensionUIResponse;

/** A rejected frame carries what the failure response needs to stay correlated. */
export interface RpcFrameRejection {
  ok: false;
  id?: string;
  command: string;
  error: string;
}

export type RpcCommandParseResult = { ok: true; command: RpcCommand } | RpcFrameRejection;

export type RpcFrameParseResult = { ok: true; frame: RpcClientFrame } | RpcFrameRejection;

/** Validate one already-JSON-parsed command frame. Never throws. */
export function parseRpcCommand(value: unknown): RpcCommandParseResult {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      command: UNKNOWN_COMMAND,
      error: 'command must be a JSON object with a "type"',
    };
  }

  const id = readStringProperty(value, "id");
  const type = readStringProperty(value, "type");
  if (type === undefined) {
    return { ok: false, id, command: UNKNOWN_COMMAND, error: 'command "type" must be a string' };
  }

  const schema = RPC_COMMAND_SCHEMA_BY_TYPE.get(type);
  if (schema === undefined) {
    return {
      ok: false,
      id,
      command: echoType(type),
      error: `unknown command type "${echoType(type)}"; expected one of ${[...RPC_COMMAND_SCHEMA_BY_TYPE.keys()].join(", ")}`,
    };
  }

  if (Check(schema, value)) return { ok: true, command: value };
  return {
    ok: false,
    id,
    command: type,
    error: `invalid "${type}" command: ${describeSchemaErrors(schema, value)}`,
  };
}

/** Validate one already-JSON-parsed stdin frame: command or UI response. Never throws. */
export function parseRpcFrame(value: unknown): RpcFrameParseResult {
  if (
    typeof value === "object" &&
    value !== null &&
    readStringProperty(value, "type") === "extension_ui_response"
  ) {
    if (Check(RpcExtensionUIResponseSchema, value)) return { ok: true, frame: value };
    return {
      ok: false,
      id: readStringProperty(value, "id"),
      command: "extension_ui_response",
      error: `invalid extension_ui_response: ${describeSchemaErrors(RpcExtensionUIResponseSchema, value)}`,
    };
  }

  const parsed = parseRpcCommand(value);
  return parsed.ok ? { ok: true, frame: parsed.command } : parsed;
}
