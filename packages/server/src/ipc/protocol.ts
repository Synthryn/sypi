import {
  type AgentSessionEvent,
  parseRpcCommand,
  parseRpcFrame,
  type RpcCommand,
  type RpcExtensionUIRequest,
  type RpcExtensionUIResponse,
  type RpcResponse,
} from "@synthryn/sypi-coding-agent";
import { type TSchema, Type } from "typebox";
import { Check, Errors } from "typebox/value";
import type { InstanceStatus } from "../types.ts";

export interface SpawnRequest {
  type: "spawn";
  cwd: string;
  label?: string;
}

export interface ListRequest {
  type: "list";
}

export interface StopRequest {
  type: "stop";
  instanceId: string;
}

export interface StatusRequest {
  type: "status";
  instanceId: string;
}

export interface RpcRequest {
  type: "rpc";
  instanceId: string;
  command: RpcCommand;
}

export interface RpcStreamRequest {
  type: "rpc_stream";
  instanceId: string;
}

export interface RequestMap {
  spawn: SpawnRequest;
  list: ListRequest;
  stop: StopRequest;
  status: StatusRequest;
  rpc: RpcRequest;
  rpc_stream: RpcStreamRequest;
}

export type ServerRequest = RequestMap[keyof RequestMap];

export interface InstanceSummary {
  id: string;
  status: InstanceStatus;
  cwd: string;
  label?: string;
  sessionId?: string;
  sessionFile?: string;
  radiusPiId?: string;
}

export interface ResponseBase {
  ok: boolean;
  error?: string;
}

export interface SpawnResponse extends ResponseBase {
  type: "spawn_result";
  instance?: InstanceSummary;
}

export interface ListResponse extends ResponseBase {
  type: "list_result";
  instances?: InstanceSummary[];
}

export interface StopResponse extends ResponseBase {
  type: "stop_result";
  instanceId?: string;
}

export interface StatusResponse extends ResponseBase {
  type: "status_result";
  instance?: InstanceSummary;
}

export interface RpcBridgeResponse extends ResponseBase {
  type: "rpc_result";
  response: RpcResponse;
}

export interface RpcReadyResponse extends ResponseBase {
  type: "rpc_ready";
  instance?: InstanceSummary;
}

export interface ErrorResponse extends ResponseBase {
  type: "error";
  ok: false;
  error: string;
}

export interface ResponseMap {
  spawn: SpawnResponse;
  list: ListResponse;
  stop: StopResponse;
  status: StatusResponse;
  rpc: RpcBridgeResponse;
  rpc_stream: RpcReadyResponse;
}

export type ServerResponse = ResponseMap[keyof ResponseMap] | ErrorResponse;
export type RpcClientMessage = RpcCommand | RpcExtensionUIResponse;
export type RpcServerMessage =
  | RpcReadyResponse
  | RpcResponse
  | AgentSessionEvent
  | RpcExtensionUIRequest
  | ErrorResponse;
export type ProtocolMessage = ServerRequest | ServerResponse | RpcClientMessage | RpcServerMessage;

export function encodeMessage(message: ProtocolMessage): string {
  return `${JSON.stringify(message)}\n`;
}

// ============================================================================
// Wire validation
// ============================================================================

/**
 * Every line off the socket is shape-checked here, in both directions, before
 * anything dispatches on it. Schemas stay open to unknown properties so a
 * newer peer can add fields without being rejected.
 *
 * The parse functions return the narrowed value rather than casting it, so the
 * compiler proves each schema still matches the interface it validates.
 */

const InstanceStatusSchema = Type.Union([
  Type.Literal("starting"),
  Type.Literal("online"),
  Type.Literal("stopping"),
  Type.Literal("stopped"),
  Type.Literal("error"),
]);

const InstanceSummarySchema = Type.Object({
  id: Type.String(),
  status: InstanceStatusSchema,
  cwd: Type.String(),
  label: Type.Optional(Type.String()),
  sessionId: Type.Optional(Type.String()),
  sessionFile: Type.Optional(Type.String()),
  radiusPiId: Type.Optional(Type.String()),
});

const ResponseBaseProperties = {
  ok: Type.Boolean(),
  error: Type.Optional(Type.String()),
};

// The RpcResponse union's `data` payloads are the RPC layer's contract, not this
// socket's; only the envelope a client dispatches on is checked here.
const RpcResponseEnvelopeSchema = Type.Object({
  id: Type.Optional(Type.String()),
  type: Type.Literal("response"),
  command: Type.String(),
  success: Type.Boolean(),
});

const SERVER_REQUEST_SCHEMAS = {
  spawn: Type.Object({
    type: Type.Literal("spawn"),
    cwd: Type.String(),
    label: Type.Optional(Type.String()),
  }),
  list: Type.Object({ type: Type.Literal("list") }),
  stop: Type.Object({ type: Type.Literal("stop"), instanceId: Type.String() }),
  status: Type.Object({ type: Type.Literal("status"), instanceId: Type.String() }),
  rpc: Type.Object({
    type: Type.Literal("rpc"),
    instanceId: Type.String(),
    command: Type.Unknown(),
  }),
  rpc_stream: Type.Object({ type: Type.Literal("rpc_stream"), instanceId: Type.String() }),
} satisfies Record<ServerRequest["type"], TSchema>;

const SERVER_RESPONSE_SCHEMAS = {
  spawn_result: Type.Object({
    ...ResponseBaseProperties,
    type: Type.Literal("spawn_result"),
    instance: Type.Optional(InstanceSummarySchema),
  }),
  list_result: Type.Object({
    ...ResponseBaseProperties,
    type: Type.Literal("list_result"),
    instances: Type.Optional(Type.Array(InstanceSummarySchema)),
  }),
  stop_result: Type.Object({
    ...ResponseBaseProperties,
    type: Type.Literal("stop_result"),
    instanceId: Type.Optional(Type.String()),
  }),
  status_result: Type.Object({
    ...ResponseBaseProperties,
    type: Type.Literal("status_result"),
    instance: Type.Optional(InstanceSummarySchema),
  }),
  rpc_result: Type.Object({
    ...ResponseBaseProperties,
    type: Type.Literal("rpc_result"),
    response: RpcResponseEnvelopeSchema,
  }),
  rpc_ready: Type.Object({
    ...ResponseBaseProperties,
    type: Type.Literal("rpc_ready"),
    instance: Type.Optional(InstanceSummarySchema),
  }),
  error: Type.Object({
    type: Type.Literal("error"),
    ok: Type.Literal(false),
    error: Type.String(),
  }),
} satisfies Record<ServerResponse["type"], TSchema>;

const REQUEST_SCHEMA_BY_TYPE = new Map(Object.entries(SERVER_REQUEST_SCHEMAS));
const RESPONSE_SCHEMA_BY_TYPE = new Map(Object.entries(SERVER_RESPONSE_SCHEMAS));

// A hostile line can fail in unboundedly many places; report enough to fix the
// first problem without letting one message grow without limit.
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

function readTypeProperty(value: object): string | undefined {
  if (!("type" in value)) return undefined;
  const read: unknown = value.type;
  return typeof read === "string" ? read : undefined;
}

// A rejected type is echoed back to the peer, so bound it: a megabyte-long
// `type` must not become a megabyte-long error line.
const MAX_ECHOED_TYPE_LENGTH = 60;

function echoType(type: string): string {
  return type.length <= MAX_ECHOED_TYPE_LENGTH
    ? type
    : `${type.slice(0, MAX_ECHOED_TYPE_LENGTH)}...`;
}

export interface ProtocolParseFailure {
  ok: false;
  error: string;
}

export type ServerRequestParseResult = { ok: true; request: ServerRequest } | ProtocolParseFailure;
export type ServerResponseParseResult =
  | { ok: true; response: ServerResponse }
  | ProtocolParseFailure;
export type RpcClientMessageParseResult =
  | { ok: true; message: RpcClientMessage }
  | ProtocolParseFailure;

function parseJsonLine(
  line: string,
  subject: string,
): { ok: true; value: unknown } | ProtocolParseFailure {
  try {
    return { ok: true, value: JSON.parse(line) };
  } catch (error: unknown) {
    return {
      ok: false,
      error: `ipc: ${subject} is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function lookupSchema<Schema extends TSchema>(
  schemas: Map<string, Schema>,
  value: unknown,
  subject: string,
): { ok: true; type: string; schema: Schema } | ProtocolParseFailure {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { ok: false, error: `ipc: ${subject} must be a JSON object with a "type"` };
  }
  const type = readTypeProperty(value);
  if (type === undefined) {
    return { ok: false, error: `ipc: ${subject} "type" must be a string` };
  }
  const schema = schemas.get(type);
  if (schema === undefined) {
    return {
      ok: false,
      error: `ipc: unknown ${subject} type "${echoType(type)}"; expected one of ${[...schemas.keys()].join(", ")}`,
    };
  }
  return { ok: true, type, schema };
}

/** Validate one request line. Never throws. */
export function parseRequestLine(line: string): ServerRequestParseResult {
  const json = parseJsonLine(line, "request");
  if (!json.ok) return json;

  const lookup = lookupSchema(REQUEST_SCHEMA_BY_TYPE, json.value, "request");
  if (!lookup.ok) return lookup;

  if (!Check(lookup.schema, json.value)) {
    return {
      ok: false,
      error: `ipc: invalid "${lookup.type}" request: ${describeSchemaErrors(lookup.schema, json.value)}`,
    };
  }

  if (json.value.type !== "rpc") return { ok: true, request: json.value };

  const command = parseRpcCommand(json.value.command);
  if (!command.ok) return { ok: false, error: `ipc: invalid "rpc" request: ${command.error}` };
  return {
    ok: true,
    request: { type: "rpc", instanceId: json.value.instanceId, command: command.command },
  };
}

/** Validate one response line. Never throws. */
export function parseResponseLine(line: string): ServerResponseParseResult {
  const json = parseJsonLine(line, "response");
  if (!json.ok) return json;

  const lookup = lookupSchema(RESPONSE_SCHEMA_BY_TYPE, json.value, "response");
  if (!lookup.ok) return lookup;

  if (!Check(lookup.schema, json.value)) {
    return {
      ok: false,
      error: `ipc: invalid "${lookup.type}" response: ${describeSchemaErrors(lookup.schema, json.value)}`,
    };
  }

  if (json.value.type !== "rpc_result") return { ok: true, response: json.value };

  return {
    ok: true,
    response: { ...json.value, response: json.value.response as RpcResponse },
  };
}

/** Validate one line of an open RPC stream: command or extension UI response. Never throws. */
export function parseRpcStreamLine(line: string): RpcClientMessageParseResult {
  const json = parseJsonLine(line, "rpc frame");
  if (!json.ok) return json;

  const frame = parseRpcFrame(json.value);
  return frame.ok
    ? { ok: true, message: frame.frame }
    : { ok: false, error: `ipc: ${frame.error}` };
}
