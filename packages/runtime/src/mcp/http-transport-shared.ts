import { Buffer } from "node:buffer";
import {
  parseRpcEnvelope,
  type RpcEnvelope,
  type RpcId,
  encodeRpcResponse,
} from "../../../protocol/src/rpc-envelope.ts";
import { isMcpHeaderToken } from "./header-names.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";

/** The producer proved that no request crossed the submission boundary. */
export class McpSubmissionDeniedError extends Error {}

/** Only fixed, credential-free connection failures may cross the private RPC boundary. */
export class McpHttpConnectionError extends Error {
  constructor(reason: 401 | 403 | "tls") {
    super(
      reason === "tls"
        ? "MCP HTTPS TLS verification failed"
        : `MCP HTTP authentication failed (${reason})`,
    );
  }
}
const PROTOCOL_VERSION = "2025-11-25";
export const MODERN_PROTOCOL_VERSION = "2026-07-28";
export const VERSION_META = "io.modelcontextprotocol/protocolVersion";
export const CAPABILITIES_META = "io.modelcontextprotocol/clientCapabilities";
const MAX_RESPONSE_BYTES = MAX_CONTROL_FRAME_BYTES * 4;
const MAX_SSE_EVENT_BYTES = MAX_CONTROL_FRAME_BYTES * 4;
const MAX_SSE_LINE_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_QUEUED_FRAMES = 256;
const MAX_QUEUED_BYTES = MAX_CONTROL_FRAME_BYTES * 8;
const MAX_RECEIVED_FRAMES = 16_384;
const MAX_RECEIVED_BYTES = MAX_CONTROL_FRAME_BYTES * 64;
const MAX_ACTIVE_REQUESTS = 16;
const MAX_LIFETIME_MS = 240 * 60_000;
// Receive totals renew each window: they stop floods, not long-lived servers.
export const RECEIVE_WINDOW_MS = 60_000;

export interface StatelessHttpTransportLimits {
  readonly maxResponseBytes: number;
  readonly maxSseEventBytes: number;
  readonly maxSseLineBytes: number;
  readonly maxQueuedFrames: number;
  readonly maxQueuedBytes: number;
  readonly maxReceivedFrames: number;
  readonly maxReceivedBytes: number;
  readonly maxActiveRequests: number;
  readonly maxLifetimeMs: number;
}

export interface StatelessHttpTransportOptions {
  readonly protocolVersion:
    | typeof PROTOCOL_VERSION
    | typeof MODERN_PROTOCOL_VERSION
    | "2025-06-18"
    | "2025-03-26";
  /** HTTPS or canonical literal-loopback HTTP, without URL credentials. */
  readonly endpoint: string;
  readonly authentication?: McpHttpAuthentication;
  readonly fetch: (input: string, init: RequestInit) => Promise<Response>;
  readonly signal: AbortSignal;
  readonly isCurrentAuthority: () => boolean;
  /** Exact live invocation guard, checked only immediately before submitting a POST. */
  readonly authorizeSubmission?: () => boolean;
  readonly limits: StatelessHttpTransportLimits;
  /** Caller-supplied tool definitions, captured and validated for modern parameter headers.
   * Invalid annotations refuse construction; legacy HTTP ignores this metadata.
   */
  readonly tools?: readonly {
    readonly name: string;
    readonly inputSchema: Readonly<Record<string, unknown>>;
  }[];
}

export interface McpHttpAuthentication {
  readonly origin: string;
  /** Header name to value: the bearer token and any headers configured for the server. */
  readonly headers: Readonly<Record<string, string>>;
}

export function authenticationHeaders(
  endpoint: string,
  authentication: McpHttpAuthentication | undefined,
): Readonly<Record<string, string>> {
  if (!authentication) return {};
  const entries = Object.entries(authentication.headers);
  if (
    authentication.origin !== new URL(endpoint).origin ||
    entries.length === 0 ||
    entries.length > 33 ||
    new Set(entries.map(([name]) => name.toLowerCase())).size !== entries.length ||
    entries.some(
      ([name, value]) =>
        !isMcpHeaderToken(name) || !/^[\x20-\x7e]+$/u.test(value) || value.trim() !== value,
    )
  )
    throw new TypeError("Invalid origin-bound MCP authentication");
  return { ...authentication.headers };
}

export function httpRequestError(error: unknown): Error {
  let cause: unknown = error;
  for (let depth = 0; depth < 4 && cause && typeof cause === "object"; depth++) {
    const value = cause as { code?: unknown; cause?: unknown };
    if (
      typeof value.code === "string" &&
      /CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY_LEAF_SIGNATURE/iu.test(value.code)
    )
      return new McpHttpConnectionError("tls");
    cause = value.cause;
  }
  return new Error("MCP HTTP request failed (network or refused redirect)");
}

export interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

export function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

export function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error("MCP HTTP transport stopped");
}

export function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("MCP HTTP transport aborted");
}

export function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>, reason: Error): void {
  void reader.cancel(reason).catch(() => undefined);
}

export function rpcIdKey(id: RpcId): string {
  return typeof id === "string" ? "s:" + id : "n:" + String(id);
}

export function checkedEndpoint(value: string): string {
  const authority = /^https?:\/\/([^/?#]*)/iu.exec(value)?.[1];
  if (!authority || authority.includes("@") || value.includes("\\")) {
    throw new TypeError("MCP HTTP endpoint must not contain userinfo or ambiguous authority");
  }
  const parsed = new URL(value);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    parsed.username !== "" ||
    parsed.password !== "" ||
    parsed.search !== "" ||
    parsed.hash !== ""
  ) {
    throw new TypeError("MCP HTTP endpoint must not contain credentials, query or fragment");
  }
  if (parsed.protocol === "https:") return parsed.href;

  let host: string;
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close < 0) throw new TypeError("MCP HTTP endpoint has an invalid IPv6 host");
    host = authority.slice(0, close + 1);
    const port = authority.slice(close + 1);
    if (port !== "" && !/^:[0-9]+$/u.test(port)) {
      throw new TypeError("MCP HTTP endpoint has an invalid port");
    }
    if (host.toLowerCase() !== "[::1]") {
      throw new TypeError("MCP HTTP endpoint must use a literal loopback address");
    }
  } else {
    const colon = authority.lastIndexOf(":");
    host = colon < 0 ? authority : authority.slice(0, colon);
    if (colon >= 0 && !/^:[0-9]+$/u.test(authority.slice(colon))) {
      throw new TypeError("MCP HTTP endpoint has an invalid port");
    }
    const octets =
      /^127\.((?:0|[1-9][0-9]{0,2}))\.((?:0|[1-9][0-9]{0,2}))\.((?:0|[1-9][0-9]{0,2}))$/u.exec(
        host,
      );
    if (
      !octets ||
      octets.slice(1).some((octet) => Number(octet) > 255) ||
      parsed.hostname !== host
    ) {
      throw new TypeError("MCP HTTP endpoint must use a canonical literal loopback address");
    }
  }
  return parsed.href;
}

export function checkedLimits(limits: StatelessHttpTransportLimits): StatelessHttpTransportLimits {
  const checks = [
    ["maxResponseBytes", MAX_RESPONSE_BYTES],
    ["maxSseEventBytes", MAX_SSE_EVENT_BYTES],
    ["maxSseLineBytes", MAX_SSE_LINE_BYTES],
    ["maxQueuedFrames", MAX_QUEUED_FRAMES],
    ["maxQueuedBytes", MAX_QUEUED_BYTES],
    ["maxReceivedFrames", MAX_RECEIVED_FRAMES],
    ["maxReceivedBytes", MAX_RECEIVED_BYTES],
    ["maxActiveRequests", MAX_ACTIVE_REQUESTS],
    ["maxLifetimeMs", MAX_LIFETIME_MS],
  ] as const;
  for (const [name, maximum] of checks) {
    const value = limits[name];
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new RangeError("MCP HTTP transport " + name + " is outside its finite safety bound");
    }
  }
  return Object.freeze({ ...limits });
}

/** Fails the one request it belongs to, never the server. */
export class McpResultTooLargeError extends RangeError {}

/** The error reply a transport hands up in place of a result it could not take. */
export function errorReplyFrame(id: RpcId, message: string): Uint8Array {
  return encodeRpcResponse(id, { error: { code: -32000, message } });
}

/** Log and progress notices: traffic beside a reply, never part of its allowance. */
export function isMcpNotice(message: RpcEnvelope): boolean {
  return (
    message.kind === "notification" &&
    (message.method === "notifications/message" || message.method === "notifications/progress")
  );
}

export function normalizeRpc(
  json: string,
  authentication?: McpHttpAuthentication,
): { readonly frame: Uint8Array; readonly message: RpcEnvelope } {
  // Inspect decoded JSON too: a peer can escape credential bytes on the wire.
  const parsed: unknown = JSON.parse(json);
  if (authentication) {
    const text = JSON.stringify(parsed);
    for (const [name, value] of Object.entries(authentication.headers)) {
      const secret =
        name.toLowerCase() === "authorization" && value.startsWith("Bearer ")
          ? value.slice(7)
          : value;
      // A very short value would match unrelated text; the vault holds real secrets.
      if (secret.length >= 8 && text.includes(JSON.stringify(secret).slice(1, -1)))
        throw new Error("MCP response contains a configured credential");
    }
  }
  let compact = "";
  let inString = false;
  let escaped = false;
  for (const character of json) {
    if (inString) {
      compact += character;
      if (escaped) escaped = false;
      else if (character === "\\") escaped = true;
      else if (character === '"') inString = false;
    } else if (character === '"') {
      compact += character;
      inString = true;
    } else if (
      character !== " " &&
      character !== "\t" &&
      character !== "\r" &&
      character !== "\n"
    ) {
      compact += character;
    }
  }
  const frame = new TextEncoder().encode(compact + "\n");
  if (frame.byteLength > MAX_CONTROL_FRAME_BYTES) {
    throw new McpResultTooLargeError("MCP HTTP response exceeded the control frame limit");
  }
  return { frame, message: parseRpcEnvelope(frame) };
}

export function mediaType(response: Response): string {
  return (response.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

export function headerValue(value: string): string {
  if (
    /^[\t\x20-\x7e]*$/u.test(value) &&
    value.trim() === value &&
    !(value.startsWith("=?base64?") && value.endsWith("?="))
  ) {
    return value;
  }
  return "=?base64?" + Buffer.from(value, "utf8").toString("base64") + "?=";
}

export function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

interface ParameterHeader {
  readonly path: readonly string[];
  readonly name: string;
  readonly type: "string" | "integer" | "boolean";
}

export function parameterHeaders(
  tools: StatelessHttpTransportOptions["tools"],
): ReadonlyMap<string, readonly ParameterHeader[]> {
  const result = new Map<string, readonly ParameterHeader[]>();
  for (const tool of tools ?? []) {
    const headers: ParameterHeader[] = [];
    const names = new Set<string>();
    const invalid = new TypeError("Invalid x-mcp-header annotation for tool " + tool.name);
    const visit = (value: unknown, path: readonly string[], reachable: boolean): void => {
      const schema = objectValue(value);
      if (!schema) return;
      if (Object.hasOwn(schema, "x-mcp-header")) {
        const name = schema["x-mcp-header"];
        const type = schema["type"];
        if (
          !reachable ||
          path.length === 0 ||
          Object.hasOwn(schema, "$ref") ||
          typeof name !== "string" ||
          !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(name) ||
          names.has(name.toLowerCase()) ||
          (type !== "string" && type !== "integer" && type !== "boolean")
        ) {
          throw invalid;
        }
        names.add(name.toLowerCase());
        headers.push({ path, name: "mcp-param-" + name, type });
      }
      for (const [keyword, child] of Object.entries(schema)) {
        if (keyword === "properties") {
          for (const [key, property] of Object.entries(objectValue(child) ?? {})) {
            visit(property, [...path, key], reachable && !Object.hasOwn(schema, "$ref"));
          }
        } else if (
          keyword === "$defs" ||
          keyword === "definitions" ||
          keyword === "patternProperties" ||
          keyword === "dependentSchemas"
        ) {
          for (const subschema of Object.values(objectValue(child) ?? {})) {
            visit(subschema, path, false);
          }
        } else if (
          [
            "items",
            "prefixItems",
            "contains",
            "additionalItems",
            "additionalProperties",
            "unevaluatedItems",
            "unevaluatedProperties",
            "propertyNames",
            "oneOf",
            "anyOf",
            "allOf",
            "not",
            "if",
            "then",
            "else",
            "contentSchema",
          ].includes(keyword)
        ) {
          for (const subschema of Array.isArray(child) ? child : [child]) {
            visit(subschema, path, false);
          }
        }
      }
    };
    if (result.has(tool.name)) throw invalid;
    visit(tool.inputSchema, [], true);
    result.set(tool.name, headers);
  }
  return result;
}

export function mirrorParameters(
  headers: Record<string, string>,
  annotations: readonly ParameterHeader[],
  args: unknown,
): void {
  for (const annotation of annotations) {
    let value = args;
    for (const key of annotation.path) {
      const object = objectValue(value);
      value = object && Object.hasOwn(object, key) ? object[key] : undefined;
    }
    if (value === undefined) continue;
    if (
      (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") ||
      (annotation.type === "integer" &&
        (typeof value !== "number" || !Number.isSafeInteger(value))) ||
      (annotation.type === "string" && typeof value !== "string") ||
      (annotation.type === "boolean" && typeof value !== "boolean")
    ) {
      throw new TypeError("Invalid x-mcp-header parameter value for " + annotation.name);
    }
    headers[annotation.name] = headerValue(String(value));
  }
}

/** The receive limits of every HTTP server connection. */
export const httpLimits = (sessionMs: number) => ({
  maxResponseBytes: 4 * 1024 * 1024,
  maxSseEventBytes: 4 * 1024 * 1024,
  maxSseLineBytes: 1024 * 1024,
  maxQueuedFrames: 256,
  maxQueuedBytes: 8 * 1024 * 1024,
  maxReceivedFrames: 16384,
  maxReceivedBytes: 64 * 1024 * 1024,
  maxActiveRequests: 16,
  maxLifetimeMs: sessionMs,
});
