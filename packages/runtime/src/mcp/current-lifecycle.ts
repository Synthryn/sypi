import { version as sypiVersion } from "../package-version.ts";
import { randomUUID } from "node:crypto";
import {
  encodeRpcNotification,
  encodeRpcRequest,
  encodeRpcResponse,
  parseRpcEnvelope,
  receiveRpcResponse,
} from "../../../protocol/src/rpc-envelope.ts";
import type { ControlObject, ControlValue } from "../../../protocol/src/session-contract.ts";
import { object } from "./catalogue-validation.ts";

export const DEFAULT_MCP_PROTOCOL_VERSION = "2025-11-25";
export const MCP_PROTOCOL_VERSIONS = Object.freeze([
  "2024-11-05",
  "2025-03-26",
  "2025-06-18",
  "2025-11-25",
] as const);
export type McpProtocolVersion = (typeof MCP_PROTOCOL_VERSIONS)[number];
/** A revision that begins with `initialize`, whether we asked for it or the server counter-offers. */
export function isMcpProtocolVersion(value: unknown): value is McpProtocolVersion {
  return typeof value === "string" && MCP_PROTOCOL_VERSIONS.some((version) => version === value);
}
const DEFAULT_TIMEOUT_MS = 10_000;
export const MAX_CONNECT_TIMEOUT_MS = 30_000;
const DEFAULT_MAX_INITIALIZATION_FRAMES = 8;
const MAX_INITIALIZATION_FRAMES = 32;
const LOGGING_LEVELS = new Set([
  "debug",
  "info",
  "notice",
  "warning",
  "error",
  "critical",
  "alert",
  "emergency",
]);

export interface CurrentMcpTransport {
  send(frame: Uint8Array): Promise<void>;
  receive(): Promise<Uint8Array>;
  /** Opens the legacy HTTP notification channel after capability negotiation. */
  listen?(): Promise<void>;
  close(): void;
}

interface CurrentMcpServerInfo extends ControlObject {
  readonly name: string;
  readonly version: string;
}

interface CurrentMcpInitialization {
  readonly protocolVersion: McpProtocolVersion;
  readonly serverInfo: CurrentMcpServerInfo;
  readonly capabilities: ControlObject;
  /** The server's own usage notes as sent; clean them with `cleanMcpInstructions` before use. */
  readonly instructions?: string;
}

function serverInfo(value: ControlValue | undefined): value is CurrentMcpServerInfo {
  const info = object(value);
  return (
    info !== undefined &&
    typeof info["name"] === "string" &&
    info["name"].length > 0 &&
    typeof info["version"] === "string" &&
    info["version"].length > 0
  );
}

function objectValues(value: ControlObject): boolean {
  return Object.values(value).every((field) => object(field) !== undefined);
}

function optionalObjectFields(value: ControlObject, names: readonly string[]): boolean {
  return names.every((name) => !Object.hasOwn(value, name) || object(value[name]) !== undefined);
}

function optionalBooleanFields(value: ControlObject, names: readonly string[]): boolean {
  return names.every((name) => !Object.hasOwn(value, name) || typeof value[name] === "boolean");
}

function capabilities(value: ControlValue | undefined): value is ControlObject {
  const fields = object(value);
  if (!fields || !optionalObjectFields(fields, ["logging", "completions"])) return false;

  if (Object.hasOwn(fields, "experimental")) {
    const experimental = object(fields["experimental"]);
    if (!experimental || !objectValues(experimental)) return false;
  }
  for (const [name, booleanFields] of [
    ["prompts", ["listChanged"]],
    ["resources", ["subscribe", "listChanged"]],
    ["tools", ["listChanged"]],
  ] as const) {
    if (Object.hasOwn(fields, name)) {
      const capability = object(fields[name]);
      if (!capability || !optionalBooleanFields(capability, booleanFields)) return false;
    }
  }

  if (Object.hasOwn(fields, "tasks")) {
    const tasks = object(fields["tasks"]);
    if (!tasks || !optionalObjectFields(tasks, ["list", "cancel"])) return false;
    if (Object.hasOwn(tasks, "requests")) {
      const requests = object(tasks["requests"]);
      if (!requests) return false;
      if (Object.hasOwn(requests, "tools")) {
        const tools = object(requests["tools"]);
        if (!tools || !optionalObjectFields(tools, ["call"])) return false;
      }
    }
  }
  return true;
}

function loggingNotification(params: ControlValue | undefined): boolean {
  const fields = object(params);
  const level = fields?.["level"];
  return (
    fields !== undefined &&
    typeof level === "string" &&
    LOGGING_LEVELS.has(level) &&
    Object.hasOwn(fields, "data") &&
    (!Object.hasOwn(fields, "logger") || typeof fields["logger"] === "string") &&
    (!Object.hasOwn(fields, "_meta") || object(fields["_meta"]) !== undefined)
  );
}

/** Sent by a transport, never by a server we rely on, after it had to start a new session. */
export const MCP_SESSION_RESTARTED = "notifications/sypi/session_restarted";

function initializationResult(
  value: ControlValue,
  pinned: McpProtocolVersion | undefined,
): CurrentMcpInitialization {
  const result = object(value);
  const version = result?.["protocolVersion"];
  if (
    !result ||
    !isMcpProtocolVersion(version) ||
    (pinned !== undefined && version !== pinned) ||
    !serverInfo(result["serverInfo"]) ||
    !capabilities(result["capabilities"])
  ) {
    throw new Error("MCP server returned an invalid or unsupported initialization result");
  }
  return {
    protocolVersion: version,
    serverInfo: result["serverInfo"],
    capabilities: result["capabilities"],
    ...(typeof result["instructions"] === "string" ? { instructions: result["instructions"] } : {}),
  };
}

export async function initializeCurrentMcp(
  transport: CurrentMcpTransport,
  options: {
    readonly protocolVersion?: McpProtocolVersion;
    /** The user chose the revision: a counter-offer is refused. */
    readonly exactProtocolVersion?: boolean;
    readonly signal?: AbortSignal;
    readonly timeoutMs?: number;
    readonly maxInitializationFrames?: number;
    /** What the client offers the server, e.g. `roots`; nothing by default. */
    readonly clientCapabilities?: ControlObject;
  } = {},
): Promise<CurrentMcpInitialization> {
  let closed = false;
  const closeOnce = () => {
    if (closed) return;
    closed = true;
    transport.close();
  };

  let timer: ReturnType<typeof setTimeout> | undefined;
  let abortListener: (() => void) | undefined;
  let cancellationReason: Error | undefined;
  let rejectCancellation!: (error: Error) => void;
  const cancellation = new Promise<never>((_resolve, reject) => {
    rejectCancellation = reject;
  });
  const interrupt = (error: Error) => {
    if (cancellationReason !== undefined) return;
    cancellationReason = error;
    rejectCancellation(error);
  };

  try {
    const version = options.protocolVersion ?? DEFAULT_MCP_PROTOCOL_VERSION;
    if (!isMcpProtocolVersion(version)) throw new TypeError("Unsupported MCP protocol revision");
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_CONNECT_TIMEOUT_MS) {
      throw new RangeError(
        `MCP initialization timeout must be between 1 and ${MAX_CONNECT_TIMEOUT_MS}ms`,
      );
    }
    const maxFrames = options.maxInitializationFrames ?? DEFAULT_MAX_INITIALIZATION_FRAMES;
    if (
      !Number.isSafeInteger(maxFrames) ||
      maxFrames < 1 ||
      maxFrames > MAX_INITIALIZATION_FRAMES
    ) {
      throw new RangeError(
        `MCP initialization frame allowance must be between 1 and ${MAX_INITIALIZATION_FRAMES}`,
      );
    }

    if (options.signal?.aborted) {
      interrupt(
        options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error("MCP initialization aborted"),
      );
    } else if (options.signal) {
      abortListener = () =>
        interrupt(
          options.signal?.reason instanceof Error
            ? options.signal.reason
            : new Error("MCP initialization aborted"),
        );
      options.signal.addEventListener("abort", abortListener, { once: true });
    }

    timer = setTimeout(() => interrupt(new Error("MCP initialization timed out")), timeoutMs);
    const requestId = randomUUID();
    const initialize = async (): Promise<CurrentMcpInitialization> => {
      if (cancellationReason) throw cancellationReason;
      await transport.send(
        encodeRpcRequest("initialize", requestId, {
          protocolVersion: version,
          capabilities: options.clientCapabilities ?? {},
          clientInfo: { name: "SyPi", version: sypiVersion() },
        }),
      );
      if (cancellationReason) throw cancellationReason;

      for (let frameCount = 0; frameCount < maxFrames; frameCount++) {
        const frame = await transport.receive();
        if (cancellationReason) throw cancellationReason;
        const message = parseRpcEnvelope(frame);
        if (message.kind === "response") {
          const response = receiveRpcResponse(frame, requestId, (envelope) => envelope);
          if ("error" in response) {
            throw new Error(`MCP initialization failed: ${response.error.message}`);
          }
          const result = initializationResult(
            response.result,
            options.exactProtocolVersion ? version : undefined,
          );
          if (cancellationReason) throw cancellationReason;

          await transport.send(encodeRpcNotification("notifications/initialized"));
          if (cancellationReason) throw cancellationReason;
          return result;
        }
        if (message.kind === "request") {
          if (message.method === "ping") {
            if (message.params !== undefined && object(message.params) === undefined) {
              throw new Error("MCP ping request has invalid parameters");
            }
            await transport.send(encodeRpcResponse(message.id, { result: {} }));
            if (cancellationReason) throw cancellationReason;
            continue;
          }
          await transport.send(
            encodeRpcResponse(message.id, {
              error: { code: -32601, message: "Method not supported during initialization" },
            }),
          );
          if (cancellationReason) throw cancellationReason;
          throw new Error("MCP server sent an unsupported request during initialization");
        }
        if (message.kind === "notification") {
          if (message.method === "notifications/message" && !loggingNotification(message.params)) {
            throw new Error("MCP server sent an invalid logging notification");
          }
          continue;
        }
        throw new Error("MCP server sent an unmatched JSON-RPC error during initialization");
      }
      throw new Error("MCP initialization exceeded its frame allowance");
    };
    return await Promise.race([initialize(), cancellation]);
  } catch (error) {
    closeOnce();
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (abortListener) options.signal?.removeEventListener("abort", abortListener);
  }
}
