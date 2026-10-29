import { Buffer } from "node:buffer";
import { createParser } from "eventsource-parser";
import {
  parseRpcEnvelope,
  type RpcEnvelope,
  type RpcId,
} from "../../../protocol/src/rpc-envelope.ts";
import { MAX_CONTROL_FRAME_BYTES } from "../../../protocol/src/session-contract.ts";
import type { CurrentMcpTransport } from "./current-lifecycle.ts";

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
const MODERN_PROTOCOL_VERSION = "2026-07-28";
const VERSION_META = "io.modelcontextprotocol/protocolVersion";
const CAPABILITIES_META = "io.modelcontextprotocol/clientCapabilities";
const MAX_RESPONSE_BYTES = MAX_CONTROL_FRAME_BYTES * 4;
const MAX_SSE_EVENT_BYTES = MAX_CONTROL_FRAME_BYTES * 4;
const MAX_SSE_LINE_BYTES = MAX_CONTROL_FRAME_BYTES;
const MAX_QUEUED_FRAMES = 256;
const MAX_QUEUED_BYTES = MAX_CONTROL_FRAME_BYTES * 8;
const MAX_RECEIVED_FRAMES = 16_384;
const MAX_RECEIVED_BYTES = MAX_CONTROL_FRAME_BYTES * 64;
const MAX_ACTIVE_REQUESTS = 16;
const MAX_LIFETIME_MS = 30 * 60_000;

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
  readonly header: string;
  readonly value: string;
}

function authenticationHeaders(
  endpoint: string,
  authentication: McpHttpAuthentication | undefined,
): Readonly<Record<string, string>> {
  if (!authentication) return {};
  if (
    authentication.origin !== new URL(endpoint).origin ||
    !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u.test(authentication.header) ||
    /^(?:accept|content-.*|host|connection|cookie|proxy-.*|sec-.*|mcp-.*|transfer-encoding|user-agent)$/iu.test(
      authentication.header,
    ) ||
    !/^[\x20-\x7e]+$/u.test(authentication.value) ||
    authentication.value.trim() !== authentication.value
  )
    throw new TypeError("Invalid origin-bound MCP authentication");
  return { [authentication.header]: authentication.value };
}

function httpRequestError(error: unknown): Error {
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

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(reason?: unknown): void;
}

interface QueuedFrame {
  readonly frame: Uint8Array;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function asError(value: unknown): Error {
  return value instanceof Error ? value : new Error("MCP HTTP transport stopped");
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error("MCP HTTP transport aborted");
}

function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>, reason: Error): void {
  void reader.cancel(reason).catch(() => undefined);
}

function rpcIdKey(id: RpcId): string {
  return typeof id === "string" ? "s:" + id : "n:" + String(id);
}

function checkedEndpoint(value: string): string {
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

function checkedLimits(limits: StatelessHttpTransportLimits): StatelessHttpTransportLimits {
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

function normalizeRpc(
  json: string,
  authentication?: McpHttpAuthentication,
): { readonly frame: Uint8Array; readonly message: RpcEnvelope } {
  // Inspect decoded JSON too: a peer can escape credential bytes on the wire.
  const parsed: unknown = JSON.parse(json);
  if (authentication) {
    const secret =
      authentication.header.toLowerCase() === "authorization" &&
      authentication.value.startsWith("Bearer ")
        ? authentication.value.slice(7)
        : authentication.value;
    if (JSON.stringify(parsed).includes(JSON.stringify(secret).slice(1, -1)))
      throw new Error("MCP response contains a configured credential");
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
    throw new RangeError("MCP HTTP response exceeded the control frame limit");
  }
  return { frame, message: parseRpcEnvelope(frame) };
}

function mediaType(response: Response): string {
  return (response.headers.get("content-type") ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";
}

function headerValue(value: string): string {
  if (
    /^[\t\x20-\x7e]*$/u.test(value) &&
    value.trim() === value &&
    !(value.startsWith("=?base64?") && value.endsWith("?="))
  ) {
    return value;
  }
  return "=?base64?" + Buffer.from(value, "utf8").toString("base64") + "?=";
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

interface ParameterHeader {
  readonly path: readonly string[];
  readonly name: string;
  readonly type: "string" | "integer" | "boolean";
}

function parameterHeaders(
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

function mirrorParameters(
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

/** Modern wire only: callers supply per-request metadata; no lifecycle, discovery, or replay. */
export function createStatelessHttpTransport(
  options: StatelessHttpTransportOptions,
): CurrentMcpTransport {
  const { protocolVersion, signal, isCurrentAuthority, fetch, authorizeSubmission } = options;
  const modern = protocolVersion === MODERN_PROTOCOL_VERSION;
  if (!["2025-11-25", "2025-06-18", "2025-03-26"].includes(protocolVersion) && !modern) {
    throw new TypeError("MCP HTTP transport requires an explicit supported protocol selection");
  }
  if (!signal || typeof isCurrentAuthority !== "function") {
    throw new TypeError("MCP HTTP transport requires live authority and abort inputs");
  }
  const endpoint = checkedEndpoint(options.endpoint);
  const authentication = options.authentication && Object.freeze({ ...options.authentication });
  const authHeaders = authenticationHeaders(endpoint, authentication);
  const limits = checkedLimits(options.limits);
  const toolHeaders = modern ? parameterHeaders(options.tools) : undefined;
  const queue: QueuedFrame[] = [];
  const receivers: Deferred<Uint8Array>[] = [];
  const readers = new Set<ReadableStreamDefaultReader<Uint8Array>>();
  const clientRequestIds = new Set<string>();
  const clientRequests = new Set<string>();
  const clientResponses = new Set<string>();
  const serverRequests = new Set<string>();
  const requestController = new AbortController();
  let queuedBytes = 0;
  let receivedFrames = 0;
  let receivedBytes = 0;
  let activePosts = 0;
  let activeControlPosts = 0;
  let stopped: Error | undefined;
  let rejectStopped!: (error: Error) => void;
  const stoppedPromise = new Promise<never>((_resolve, reject) => {
    rejectStopped = reject;
  });
  void stoppedPromise.catch(() => undefined);

  const terminate = (error: Error) => {
    if (stopped) return;
    stopped = error;
    clearTimeout(lifetime);
    signal.removeEventListener("abort", onAbort);
    requestController.abort(error);
    for (const reader of readers) cancelReader(reader, error);
    readers.clear();
    clientRequestIds.clear();
    queue.length = 0;
    queuedBytes = 0;
    clientRequests.clear();
    clientResponses.clear();
    serverRequests.clear();
    activePosts = 0;
    activeControlPosts = 0;
    for (const receiver of receivers.splice(0)) receiver.reject(error);
    rejectStopped(error);
  };
  const onAbort = () => terminate(abortError(signal));
  const lifetime = setTimeout(
    () => terminate(new Error("MCP HTTP transport exceeded its lifetime")),
    limits.maxLifetimeMs,
  );
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();

  const raceStopped = <T>(promise: Promise<T>): Promise<T> =>
    Promise.race([promise, stoppedPromise]);
  const assertCurrent = () => {
    if (stopped) throw stopped;
    if (signal.aborted) {
      const error = abortError(signal);
      terminate(error);
      throw error;
    }
    let current = false;
    try {
      current = isCurrentAuthority();
    } catch {
      current = false;
    }
    if (!current) {
      const error = new Error("MCP HTTP transport authority is no longer current");
      terminate(error);
      throw error;
    }
  };
  const stopWith = (error: Error): never => {
    terminate(error);
    throw error;
  };

  const deliver = (frame: Uint8Array) => {
    assertCurrent();
    if (
      receivedFrames + 1 > limits.maxReceivedFrames ||
      receivedBytes + frame.byteLength > limits.maxReceivedBytes
    ) {
      stopWith(new RangeError("MCP HTTP transport exceeded its received-frame budget"));
    }
    receivedFrames++;
    receivedBytes += frame.byteLength;
    const receiver = receivers.shift();
    if (receiver) {
      receiver.resolve(frame);
      return;
    }
    if (
      queue.length + 1 > limits.maxQueuedFrames ||
      queuedBytes + frame.byteLength > limits.maxQueuedBytes
    ) {
      stopWith(new RangeError("MCP HTTP transport exceeded its queued-frame budget"));
    }
    queue.push({ frame });
    queuedBytes += frame.byteLength;
  };

  const acceptMessage = (message: RpcEnvelope, frame: Uint8Array, ownerRequest: string) => {
    assertCurrent();
    if (ownerRequest === "" && message.kind !== "notification")
      stopWith(new TypeError("MCP HTTP listener accepts notifications only"));
    if (modern && clientResponses.has(ownerRequest)) {
      stopWith(new TypeError("MCP HTTP stream sent a message after its final response"));
    }
    if (message.kind === "response") {
      const key = rpcIdKey(message.id);
      if (
        key !== ownerRequest ||
        !clientRequestIds.has(key) ||
        !clientRequests.has(key) ||
        clientResponses.has(key)
      ) {
        stopWith(new TypeError("MCP HTTP response ID was unsolicited, duplicate, or mismatched"));
      }
      clientResponses.add(key);
    } else if (message.kind === "request") {
      if (modern) {
        stopWith(new TypeError("Modern MCP HTTP does not accept independent server requests"));
      }
      const key = rpcIdKey(message.id);
      if (serverRequests.has(key) || serverRequests.size >= limits.maxActiveRequests) {
        stopWith(
          new TypeError("MCP HTTP server request ID was duplicate or over the active limit"),
        );
      }
      serverRequests.add(key);
    } else if (message.kind !== "notification") {
      stopWith(new TypeError("MCP HTTP server sent an unmatched JSON-RPC error"));
    }
    deliver(frame);
  };

  const readBoundedBody = async (body: ReadableStream<Uint8Array> | null): Promise<Uint8Array> => {
    if (!body) return new Uint8Array();
    const reader = body.getReader();
    readers.add(reader);
    const chunks: Uint8Array[] = [];
    let total = 0;
    try {
      while (true) {
        const next = await raceStopped(reader.read());
        if (next.done) break;
        assertCurrent();
        if (total + next.value.byteLength > limits.maxResponseBytes) {
          stopWith(new RangeError("MCP HTTP response exceeded its raw byte limit"));
        }
        total += next.value.byteLength;
        chunks.push(next.value.slice());
      }
    } finally {
      readers.delete(reader);
      try {
        reader.releaseLock();
      } catch {
        // A concurrent close may still own the pending read.
      }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  };

  const consumeSse = async (
    body: ReadableStream<Uint8Array>,
    ownerRequest: string,
  ): Promise<void> => {
    const reader = body.getReader();
    readers.add(reader);
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let rawBytes = 0;
    let lineBytes = 0;
    let eventBytes = 0;
    let previousWasCr = false;
    let lastTextCharacter = "";
    let parserError: Error | undefined;
    const parser = createParser({
      maxBufferSize: limits.maxSseEventBytes,
      onEvent(event) {
        if (parserError) return;
        try {
          assertCurrent();
          if (event.event !== undefined && event.event !== "message") {
            throw new TypeError("MCP HTTP SSE event used an unsupported event name");
          }
          if (event.data === "") return;
          const normalized = normalizeRpc(event.data, authentication);
          acceptMessage(normalized.message, normalized.frame, ownerRequest);
        } catch (error) {
          parserError = asError(error);
        }
      },
      onError(error) {
        if (error.type === "max-buffer-size-exceeded") {
          parserError = new RangeError("MCP HTTP SSE event exceeded its parser limit");
        }
      },
    });
    const countSseBytes = (text: string) => {
      for (const character of text) {
        if (character === "\n" && previousWasCr) {
          previousWasCr = false;
          lastTextCharacter = character;
          continue;
        }
        if (character === "\r" || character === "\n") {
          if (lineBytes === 0) eventBytes = 0;
          else eventBytes++;
          lineBytes = 0;
          previousWasCr = character === "\r";
        } else {
          previousWasCr = false;
          const codePoint = character.codePointAt(0) ?? 0;
          const byteLength =
            codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
          lineBytes += byteLength;
          eventBytes += byteLength;
          if (lineBytes > limits.maxSseLineBytes || eventBytes > limits.maxSseEventBytes) {
            throw new RangeError("MCP HTTP SSE line or event exceeded its byte limit");
          }
        }
        if (eventBytes > limits.maxSseEventBytes) {
          throw new RangeError("MCP HTTP SSE event exceeded its byte limit");
        }
        lastTextCharacter = character;
      }
    };
    const feed = (text: string) => {
      if (text === "") return;
      countSseBytes(text);
      parser.feed(text);
      if (parserError) throw parserError;
    };

    try {
      while (true) {
        const next = await raceStopped(reader.read());
        if (next.done) {
          feed(decoder.decode());
          if (lastTextCharacter === "\r") {
            parser.feed("\n");
            if (parserError) throw parserError;
          }
          if (lineBytes > 0) {
            throw new TypeError("MCP HTTP SSE ended with an unfinished line");
          }
          if (ownerRequest === "") {
            throw new Error("MCP HTTP notification stream ended unexpectedly");
          }
          if (ownerRequest !== "" && !clientResponses.has(ownerRequest)) {
            throw new TypeError("MCP HTTP SSE ended without its correlated JSON-RPC response");
          }
          clientRequests.delete(ownerRequest);
          clientResponses.delete(ownerRequest);
          return;
        }
        assertCurrent();
        if (rawBytes + next.value.byteLength > limits.maxResponseBytes) {
          stopWith(new RangeError("MCP HTTP response exceeded its raw byte limit"));
        }
        rawBytes += next.value.byteLength;
        feed(decoder.decode(next.value, { stream: true }));
        if (modern && clientResponses.has(ownerRequest)) {
          cancelReader(reader, new Error("MCP HTTP request response completed"));
          clientRequests.delete(ownerRequest);
          clientResponses.delete(ownerRequest);
          return;
        }
      }
    } catch (error) {
      stopWith(asError(error));
    } finally {
      readers.delete(reader);
      if (ownerRequest !== "" && activePosts > 0) activePosts--;
      try {
        reader.releaseLock();
      } catch {
        // Closing the transport can race the pending read.
      }
    }
  };

  const validateResponse = (response: Response) => {
    if (
      response.redirected ||
      response.type === "opaqueredirect" ||
      (response.url !== "" && response.url !== endpoint)
    ) {
      throw new TypeError("MCP HTTP redirects are not supported");
    }
    if (response.headers.has("mcp-session-id")) {
      throw new TypeError("MCP HTTP server issued an unsupported session ID");
    }
    const peerVersion = response.headers.get("mcp-protocol-version");
    if (peerVersion !== null && peerVersion !== protocolVersion) {
      throw new TypeError("MCP HTTP server returned a different protocol version");
    }
  };

  const fenceResponse = (response: Response): Response => {
    if (stopped) void response.body?.cancel(stopped).catch(() => undefined);
    return response;
  };

  const send = async (frame: Uint8Array): Promise<void> => {
    assertCurrent();
    const message = parseRpcEnvelope(frame);
    const body = new TextDecoder("utf-8", { fatal: true }).decode(frame);
    if (
      message.kind !== "request" &&
      message.kind !== "notification" &&
      message.kind !== "response"
    ) {
      throw new TypeError("MCP HTTP transport cannot send a JSON-RPC error envelope");
    }
    const headers: Record<string, string> = {
      accept: "application/json, text/event-stream",
      "content-type": "application/json",
      "mcp-protocol-version": protocolVersion,
      ...authHeaders,
    };
    if (modern) {
      // Per-request cancellation is deliberately refused; close/abort never claims remote rollback.
      if (message.kind !== "request" || message.method === "initialize") {
        throw new TypeError(
          "Modern MCP HTTP requires requests, not legacy initialization or control",
        );
      }
      const params = objectValue(message.params);
      const meta = objectValue(params?.["_meta"]);
      if (meta?.[VERSION_META] !== protocolVersion || !objectValue(meta[CAPABILITIES_META])) {
        throw new TypeError(
          "Modern MCP HTTP requires matching version and client capabilities metadata",
        );
      }
      if (!/^[\t\x20-\x7e]+$/u.test(message.method) || message.method.trim() !== message.method) {
        throw new TypeError("MCP HTTP method cannot be represented as a plain ASCII header");
      }
      headers["mcp-method"] = message.method;
      if (
        message.method === "tools/call" ||
        message.method === "prompts/get" ||
        message.method === "resources/read"
      ) {
        const name = params?.[message.method === "resources/read" ? "uri" : "name"];
        if (typeof name !== "string") {
          throw new TypeError("MCP HTTP mirrored name must be a string");
        }
        headers["mcp-name"] = headerValue(name);
        if (message.method === "tools/call") {
          mirrorParameters(headers, toolHeaders?.get(name) ?? [], params?.["arguments"]);
        }
      }
    }

    let requestKey: string | undefined;
    let serverResponseKey: string | undefined;
    if (message.kind === "request") {
      requestKey = rpcIdKey(message.id);
      if (clientRequestIds.has(requestKey) || clientRequests.size >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded or reused its active request IDs"));
      }
      clientRequestIds.add(requestKey);
      clientRequests.add(requestKey);
    } else if (message.kind === "response") {
      serverResponseKey = rpcIdKey(message.id);
      if (!serverRequests.has(serverResponseKey)) {
        throw new TypeError("MCP HTTP client response did not match a server request");
      }
    }
    const requestPost = message.kind === "request";
    if (requestPost) {
      if (activePosts >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded its active request limit"));
      }
      activePosts++;
    } else {
      if (activeControlPosts >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded its active response POST limit"));
      }
      activeControlPosts++;
    }
    let responseStreamOwnsPost = false;
    let response: Response | undefined;
    try {
      assertCurrent();
      if (authorizeSubmission) {
        const authorized: unknown = authorizeSubmission();
        if (authorized !== true)
          throw new McpSubmissionDeniedError("MCP submission authority is no longer current");
      }
      response = await raceStopped(
        fetch(endpoint, {
          method: "POST",
          headers,
          body,
          credentials: "omit",
          redirect: "error",
          signal: requestController.signal,
        })
          .catch((error: unknown) => {
            throw httpRequestError(error);
          })
          .then(fenceResponse),
      );
      assertCurrent();
      if (response === undefined) {
        throw new TypeError("MCP HTTP request did not return a response");
      }
      if (response.status === 401 || response.status === 403)
        throw new McpHttpConnectionError(response.status);
      validateResponse(response);

      if (message.kind !== "request") {
        if (response.status !== 202) {
          throw new TypeError("MCP HTTP notifications and client responses require an empty 202");
        }
        const acknowledgement = await readBoundedBody(response.body);
        if (acknowledgement.byteLength !== 0) {
          throw new TypeError("MCP HTTP 202 acknowledgement had a nonempty body");
        }
        if (serverResponseKey !== undefined) serverRequests.delete(serverResponseKey);
        return;
      }
      const modernHttpError = modern && (response.status === 400 || response.status === 404);
      if (response.status !== 200 && !modernHttpError) {
        throw new TypeError("MCP HTTP request did not receive a 200 response");
      }
      if (requestKey === undefined) {
        throw new TypeError("MCP HTTP request response has no correlated request ID");
      }

      const type = mediaType(response);
      if (type === "application/json") {
        const bytes = await readBoundedBody(response.body);
        assertCurrent();
        let text: string;
        try {
          text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
        } catch (error) {
          throw new TypeError("MCP HTTP JSON response was not valid UTF-8", { cause: error });
        }
        const normalized = normalizeRpc(text, authentication);
        if (
          modernHttpError &&
          (normalized.message.kind !== "response" ||
            !("error" in normalized.message) ||
            !(response.status === 400
              ? [-32020, -32021, -32022].includes(normalized.message.error.code)
              : normalized.message.error.code === -32601))
        ) {
          throw new TypeError("MCP HTTP error response was not a recognized modern error");
        }
        acceptMessage(normalized.message, normalized.frame, requestKey);
        if (!clientResponses.has(requestKey)) {
          throw new TypeError("MCP HTTP JSON response omitted its correlated result");
        }
        clientRequests.delete(requestKey);
        clientResponses.delete(requestKey);
        return;
      }
      if (modernHttpError) {
        throw new TypeError("MCP HTTP error response requires correlated JSON");
      }
      if (type !== "text/event-stream" || !response.body) {
        throw new TypeError("MCP HTTP server returned an unsupported response media type");
      }
      responseStreamOwnsPost = true;
      const processing = consumeSse(response.body, requestKey).catch((error: unknown) => {
        if (!stopped) terminate(asError(error));
      });
      void processing;
    } catch (error) {
      if (response?.body && !response.body.locked) {
        void response.body.cancel(asError(error)).catch(() => undefined);
      }
      if (!stopped) terminate(asError(error));
      throw stopped ?? asError(error);
    } finally {
      if (requestPost && !responseStreamOwnsPost && activePosts > 0) activePosts--;
      if (!requestPost && activeControlPosts > 0) activeControlPosts--;
    }
  };

  return {
    send,
    async listen() {
      if (modern) throw new TypeError("Modern MCP uses subscriptions/listen");
      assertCurrent();
      const response = await raceStopped(
        fetch(endpoint, {
          method: "GET",
          headers: {
            accept: "text/event-stream",
            "mcp-protocol-version": protocolVersion,
            ...authHeaders,
          },
          credentials: "omit",
          redirect: "error",
          signal: requestController.signal,
        }).then(fenceResponse),
      );
      assertCurrent();
      validateResponse(response);
      if (
        response.status !== 200 ||
        mediaType(response) !== "text/event-stream" ||
        !response.body
      ) {
        await response.body?.cancel();
        throw new Error("MCP server advertised updates but its notification stream is unavailable");
      }
      void consumeSse(response.body, "").catch((error: unknown) => terminate(asError(error)));
    },
    receive() {
      assertCurrent();
      const queued = queue.shift();
      if (queued) {
        queuedBytes -= queued.frame.byteLength;
        return Promise.resolve(queued.frame);
      }
      if (modern && receivers.length >= limits.maxActiveRequests) {
        stopWith(new RangeError("MCP HTTP transport exceeded its pending receive limit"));
      }
      const receiver = deferred<Uint8Array>();
      receivers.push(receiver);
      return raceStopped(receiver.promise).catch((error: unknown) => {
        const index = receivers.indexOf(receiver);
        if (index >= 0) receivers.splice(index, 1);
        throw error;
      });
    },
    close() {
      terminate(new Error("MCP HTTP transport closed"));
    },
  };
}

const checkedResponse = (response: Response, url: string) => {
  if (
    response.redirected ||
    response.type === "opaqueredirect" ||
    (response.url !== "" && response.url !== url)
  )
    throw new TypeError("Legacy MCP redirects are not supported");
  if (response.status === 401 || response.status === 403)
    throw new McpHttpConnectionError(response.status);
};
/** Legacy 2024 HTTP+SSE: endpoint discovery stays on the approved origin. */
export async function createLegacySseTransport(
  options: Omit<StatelessHttpTransportOptions, "protocolVersion" | "tools"> & {
    readonly protocolVersion: "2024-11-05";
  },
): Promise<CurrentMcpTransport> {
  options = Object.freeze({ ...options });
  if (options.protocolVersion !== "2024-11-05")
    throw new TypeError("Legacy HTTP+SSE requires MCP 2024-11-05");
  const endpoint = checkedEndpoint(options.endpoint);
  const authentication = options.authentication && Object.freeze({ ...options.authentication });
  const authHeaders = authenticationHeaders(endpoint, authentication);
  const limits = checkedLimits(options.limits);
  const controller = new AbortController();
  const discovered = deferred<string>();
  void discovered.promise.catch(() => {});
  const interrupted = deferred<never>();
  void interrupted.promise.catch(() => {});
  const raceStopped = <T>(work: Promise<T>): Promise<T> =>
    Promise.race([work, interrupted.promise]);
  const fenceResponse = (response: Response): Response => {
    if (stopped) void response.body?.cancel(stopped).catch(() => {});
    return response;
  };
  const queue: Uint8Array[] = [];
  const receivers: Deferred<Uint8Array>[] = [];
  let bytes = 0;
  let queuedBytes = 0;
  let frames = 0;
  let posts = 0;
  let stopped: Error | undefined;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const stop = (reason: Error) => {
    if (stopped) return;
    stopped = reason;
    controller.abort(reason);
    if (reader) cancelReader(reader, reason);
    clearTimeout(timer);
    options.signal.removeEventListener("abort", abort);
    discovered.reject(reason);
    interrupted.reject(reason);
    for (const receiver of receivers.splice(0)) receiver.reject(reason);
    queue.length = 0;
  };
  const abort = () => stop(abortError(options.signal));
  const timer = setTimeout(
    () => stop(new Error("Legacy MCP transport lifetime exceeded")),
    limits.maxLifetimeMs,
  );
  const current = () => {
    if (stopped) throw stopped;
    try {
      if (options.signal.aborted || !Object.is(options.isCurrentAuthority(), true))
        throw new Error("Legacy MCP transport disabled or authority revoked");
    } catch (error) {
      stop(asError(error));
      throw stopped;
    }
  };
  options.signal.addEventListener("abort", abort, { once: true });
  const run = async () => {
    current();
    const response = await raceStopped(
      options
        .fetch(endpoint, {
          method: "GET",
          headers: { accept: "text/event-stream", ...authHeaders },
          credentials: "omit",
          redirect: "error",
          signal: controller.signal,
        })
        .catch((error: unknown) => {
          throw httpRequestError(error);
        })
        .then(fenceResponse),
    );
    try {
      current();
      checkedResponse(response, endpoint);
      if (response.status !== 200 || mediaType(response) !== "text/event-stream" || !response.body)
        throw new TypeError("Legacy MCP requires a successful SSE endpoint");
      reader = response.body.getReader();
    } catch (error) {
      void response.body?.cancel().catch(() => {});
      throw error;
    }
    let postEndpoint: string | undefined;
    const parser = createParser({
      maxBufferSize: limits.maxSseEventBytes,
      onError(error) {
        throw error;
      },
      onEvent(event) {
        current();
        if (Buffer.byteLength(event.data, "utf8") > limits.maxSseEventBytes)
          throw new RangeError("Legacy MCP SSE event limit exceeded");
        if (++frames > limits.maxReceivedFrames)
          throw new RangeError("Legacy MCP receive frame limit exceeded");
        if (event.event === "endpoint") {
          if (postEndpoint) throw new TypeError("Legacy MCP endpoint changed");
          const target = new URL(event.data, endpoint);
          // Session queries are allowed only on the same approved origin.
          if (
            target.origin !== new URL(endpoint).origin ||
            target.username ||
            target.password ||
            target.hash
          )
            throw new TypeError("Legacy MCP endpoint must remain on its approved origin");
          postEndpoint = target.href;
          discovered.resolve(postEndpoint);
          return;
        }
        if (event.event !== "message" && event.event !== undefined)
          throw new TypeError("Unsupported legacy MCP SSE event");
        if (!postEndpoint) throw new TypeError("Legacy MCP message preceded endpoint discovery");
        const { frame } = normalizeRpc(event.data, authentication);
        const receiver = receivers.shift();
        if (receiver) receiver.resolve(frame);
        else {
          queuedBytes += frame.byteLength;
          if (queue.length >= limits.maxQueuedFrames || queuedBytes > limits.maxQueuedBytes)
            throw new RangeError("Legacy MCP receive queue limit exceeded");
          queue.push(frame);
        }
      },
    });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let lineBytes = 0;
    for (;;) {
      const chunk = await raceStopped(reader.read());
      current();
      if (chunk.done) throw new Error("Legacy MCP SSE stream closed");
      bytes += chunk.value.byteLength;
      if (bytes > limits.maxReceivedBytes)
        throw new RangeError("Legacy MCP receive byte limit exceeded");
      for (const byte of chunk.value) {
        lineBytes = byte === 10 || byte === 13 ? 0 : lineBytes + 1;
        if (lineBytes > limits.maxSseLineBytes)
          throw new RangeError("Legacy MCP SSE line limit exceeded");
      }
      parser.feed(decoder.decode(chunk.value, { stream: true }));
    }
  };
  void run().catch((error: unknown) => stop(asError(error)));
  try {
    const postEndpoint = await discovered.promise;
    current();
    return {
      async send(frame) {
        current();
        parseRpcEnvelope(frame);
        if (frame.byteLength > MAX_CONTROL_FRAME_BYTES || posts >= limits.maxActiveRequests)
          throw new RangeError("Legacy MCP submission limit exceeded");
        if (options.authorizeSubmission && !Object.is(options.authorizeSubmission(), true))
          throw new McpSubmissionDeniedError("Legacy MCP submission authority revoked");
        posts++;
        try {
          const response = await raceStopped(
            options
              .fetch(postEndpoint, {
                method: "POST",
                headers: { "content-type": "application/json", ...authHeaders },
                body: new TextDecoder("utf-8", { fatal: true }).decode(frame),
                credentials: "omit",
                redirect: "error",
                signal: controller.signal,
              })
              .catch((error: unknown) => {
                throw httpRequestError(error);
              })
              .then(fenceResponse),
          );
          current();
          checkedResponse(response, postEndpoint);
          void response.body?.cancel().catch(() => {});
          if (response.status !== 202)
            throw new TypeError("Legacy MCP POST requires a 202 acknowledgement");
        } catch (error) {
          stop(asError(error));
          throw error;
        } finally {
          posts--;
        }
      },
      receive() {
        current();
        const frame = queue.shift();
        if (frame) {
          queuedBytes -= frame.byteLength;
          return Promise.resolve(frame);
        }
        if (receivers.length >= limits.maxActiveRequests)
          throw new RangeError("Legacy MCP pending receive limit exceeded");
        const receiver = deferred<Uint8Array>();
        receivers.push(receiver);
        return receiver.promise;
      },
      close() {
        stop(new Error("Legacy MCP transport closed"));
      },
    };
  } catch (error) {
    stop(asError(error));
    throw error;
  }
}
