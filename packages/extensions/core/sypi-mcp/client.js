/**
 * sypi-mcp/client — a minimal MCP client over an injectable transport.
 *
 * Speaks the small slice of MCP sypi needs: `initialize` (+ the
 * `notifications/initialized` handshake), `tools/list`, and `tools/call`.
 * All I/O goes through the `McpTransport` seam, so tests drive it with an
 * in-memory fake server and no real subprocess. Two production transports:
 * `spawnStdioTransport` speaks to a local MCP server over its stdin/stdout
 * using the NDJSON codec in `./rpc.ts`; `createHttpTransport` speaks MCP's
 * streamable-http transport to a remote server (each JSON-RPC frame is an
 * HTTP POST; the response is JSON or an SSE stream re-framed to NDJSON).
 */
import { spawn } from "node:child_process";
import { bearerForResource } from "./audience.js";
import { encodeMessage, isFailure, isResponse, MessageDecoder } from "./rpc.js";
import { resolveSpawnEnv } from "./spawn-env.js";
export { resolveSpawnEnv };
/** MCP protocol revision this client advertises during `initialize`. */
export const PROTOCOL_VERSION = "2024-11-05";
const DEFAULT_TIMEOUT_MS = 15_000;
/** Error carrying a JSON-RPC error code from an MCP server. */
export class McpError extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "McpError";
    this.code = code;
  }
}
function isRecord(value) {
  return typeof value === "object" && value !== null;
}
function extractTools(result) {
  if (!isRecord(result) || !Array.isArray(result["tools"])) return [];
  const tools = [];
  for (const entry of result["tools"]) {
    if (!isRecord(entry)) continue;
    const name = entry["name"];
    if (typeof name !== "string" || name === "") continue;
    const tool = { name };
    if (typeof entry["description"] === "string") tool.description = entry["description"];
    if (entry["inputSchema"] !== undefined) tool.inputSchema = entry["inputSchema"];
    if (entry["outputSchema"] !== undefined) tool.outputSchema = entry["outputSchema"];
    tools.push(tool);
  }
  return tools;
}
function extractPrompts(result) {
  if (!isRecord(result) || !Array.isArray(result["prompts"])) return [];
  const prompts = [];
  for (const entry of result["prompts"]) {
    if (!isRecord(entry) || typeof entry["name"] !== "string" || entry["name"] === "") continue;
    const args = [];
    if (Array.isArray(entry["arguments"])) {
      for (const argument of entry["arguments"]) {
        if (!isRecord(argument) || typeof argument["name"] !== "string" || argument["name"] === "")
          continue;
        args.push({
          name: argument["name"],
          ...(typeof argument["description"] === "string"
            ? { description: argument["description"] }
            : {}),
          required: argument["required"] === true,
        });
      }
    }
    prompts.push({
      name: entry["name"],
      ...(typeof entry["description"] === "string" ? { description: entry["description"] } : {}),
      arguments: args,
    });
  }
  return prompts;
}
function extractResources(result) {
  if (!isRecord(result) || !Array.isArray(result["resources"])) return [];
  const resources = [];
  for (const entry of result["resources"]) {
    if (!isRecord(entry) || typeof entry["uri"] !== "string" || typeof entry["name"] !== "string")
      continue;
    resources.push({
      uri: entry["uri"],
      name: entry["name"],
      ...(typeof entry["description"] === "string" ? { description: entry["description"] } : {}),
      ...(typeof entry["mimeType"] === "string" ? { mimeType: entry["mimeType"] } : {}),
    });
  }
  return resources;
}
function extractResourceTemplates(result) {
  if (!isRecord(result) || !Array.isArray(result["resourceTemplates"])) return [];
  const templates = [];
  for (const entry of result["resourceTemplates"]) {
    if (
      !isRecord(entry) ||
      typeof entry["uriTemplate"] !== "string" ||
      typeof entry["name"] !== "string"
    )
      continue;
    templates.push({
      uriTemplate: entry["uriTemplate"],
      name: entry["name"],
      ...(typeof entry["description"] === "string" ? { description: entry["description"] } : {}),
      ...(typeof entry["mimeType"] === "string" ? { mimeType: entry["mimeType"] } : {}),
    });
  }
  return templates;
}
function extractPrompt(result) {
  if (!isRecord(result) || !Array.isArray(result["messages"])) return { messages: [] };
  const messages = [];
  for (const message of result["messages"]) {
    if (
      !isRecord(message) ||
      typeof message["role"] !== "string" ||
      message["content"] === undefined
    )
      continue;
    messages.push({ role: message["role"], content: message["content"] });
  }
  return {
    ...(typeof result["description"] === "string" ? { description: result["description"] } : {}),
    messages,
  };
}
function extractResourceRead(result) {
  if (!isRecord(result) || !Array.isArray(result["contents"])) return { contents: [] };
  return { contents: result["contents"] };
}
function extractCallResult(result) {
  const blocks = [];
  let isError = false;
  let structuredContent;
  if (isRecord(result)) {
    if (result["isError"] === true) isError = true;
    const content = result["content"];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!isRecord(block) || typeof block["type"] !== "string") continue;
        blocks.push(block);
      }
    }
    structuredContent = result["structuredContent"];
  }
  const out = { content: blocks, isError };
  if (structuredContent !== undefined) out.structuredContent = structuredContent;
  return out;
}
export class McpClient {
  transport;
  decoder = new MessageDecoder();
  pending = new Map();
  clientName;
  clientVersion;
  timeoutMs;
  nextId = 1;
  closed = false;
  serverCapabilities = {};
  constructor(transport, options) {
    this.transport = transport;
    this.clientName = options?.clientName ?? "sypi-mcp";
    this.clientVersion = options?.clientVersion ?? "0.1.0";
    this.timeoutMs = options?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    transport.onData((chunk) => {
      this.receive(chunk);
    });
    transport.onClose(() => {
      this.failAll(new Error("MCP transport closed"));
    });
  }
  /** Run the `initialize` handshake, then send `notifications/initialized`. */
  async initialize() {
    const result = await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: this.clientName, version: this.clientVersion },
    });
    const version = isRecord(result) ? result["protocolVersion"] : undefined;
    if (version !== PROTOCOL_VERSION) {
      const selected = typeof version === "string" ? `"${version}"` : "missing";
      this.close();
      throw new Error(
        `MCP server selected unsupported protocol version ${selected} (client supports "${PROTOCOL_VERSION}")`,
      );
    }
    this.serverCapabilities =
      isRecord(result) && isRecord(result["capabilities"]) ? result["capabilities"] : {};
    this.notify("notifications/initialized", {});
  }
  get supportsPrompts() {
    return isRecord(this.serverCapabilities["prompts"]);
  }
  get supportsResources() {
    return isRecord(this.serverCapabilities["resources"]);
  }
  async listTools() {
    return extractTools(await this.request("tools/list", {}));
  }
  async listPrompts() {
    try {
      return extractPrompts(await this.request("prompts/list", {}));
    } catch (error) {
      if (error instanceof McpError && error.code === -32601) return [];
      throw error;
    }
  }
  async getPrompt(name, args) {
    return extractPrompt(await this.request("prompts/get", { name, arguments: args }));
  }
  async listResources() {
    try {
      return extractResources(await this.request("resources/list", {}));
    } catch (error) {
      if (error instanceof McpError && error.code === -32601) return [];
      throw error;
    }
  }
  async listResourceTemplates() {
    try {
      return extractResourceTemplates(await this.request("resources/templates/list", {}));
    } catch (error) {
      if (error instanceof McpError && error.code === -32601) return [];
      throw error;
    }
  }
  async readResource(uri) {
    return extractResourceRead(await this.request("resources/read", { uri }));
  }
  async callTool(name, args) {
    return extractCallResult(await this.request("tools/call", { name, arguments: args ?? {} }));
  }
  /** Reject all in-flight requests and terminate the transport. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("MCP client closed"));
    this.transport.close();
  }
  receive(chunk) {
    for (const message of this.decoder.push(chunk)) {
      this.dispatch(message);
    }
  }
  dispatch(message) {
    if (!isResponse(message)) return; // notifications / server requests: unused
    if (typeof message.id !== "number") return;
    const waiter = this.pending.get(message.id);
    if (waiter === undefined) return;
    this.pending.delete(message.id);
    if (isFailure(message)) {
      waiter.reject(new McpError(message.error.code, message.error.message));
    } else {
      waiter.resolve(message.result);
    }
  }
  request(method, params) {
    if (this.closed) return Promise.reject(new Error("MCP client closed"));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`MCP request "${method}" timed out`));
      }, this.timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.transport.send(encodeMessage({ jsonrpc: "2.0", id, method, params }));
    });
  }
  notify(method, params) {
    if (this.closed) return;
    this.transport.send(encodeMessage({ jsonrpc: "2.0", method, params }));
  }
  failAll(error) {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }
}
/**
 * Production transport: spawn an MCP server subprocess and pipe JSON-RPC over
 * its stdin/stdout. A spawn failure surfaces as an `onClose` so the client
 * rejects its pending handshake instead of hanging.
 */
export function spawnStdioTransport(config) {
  const child = spawn(config.command, config.args, {
    stdio: ["pipe", "pipe", "pipe"],
    env: resolveSpawnEnv(config),
  });
  const dataListeners = [];
  const closeListeners = [];
  let disconnected = false;
  const emitClose = () => {
    if (disconnected) return; // idempotent: error + close may both fire
    disconnected = true;
    for (const listener of closeListeners) listener();
  };
  child.stdout?.on("data", (chunk) => {
    const text = chunk.toString("utf8");
    for (const listener of dataListeners) listener(text);
  });
  // A crashed server breaks these pipes. Without an 'error' listener the write-
  // end EPIPE (or an ERR_STREAM_DESTROYED) surfaces as an unhandled 'error'
  // event and takes the whole host down. Swallow it: a dead server is a clean
  // disconnect, not a crash. Pending requests then reject via onClose.
  child.stdin?.on("error", emitClose);
  child.stdout?.on("error", emitClose);
  child.stderr?.on("error", emitClose);
  child.on("close", emitClose);
  child.on("error", emitClose);
  return {
    send(frame) {
      const stdin = child.stdin;
      if (stdin === null || stdin.destroyed) return; // server gone: no-op, request will time out
      try {
        stdin.write(frame);
      } catch {
        // A synchronous throw (write-after-destroy race) is the same signal:
        // the server is gone. Degrade to a disconnect, never propagate.
        emitClose();
      }
    },
    onData(listener) {
      dataListeners.push(listener);
    },
    onClose(listener) {
      closeListeners.push(listener);
    },
    close() {
      child.kill();
    },
  };
}
function parseOutgoing(frame) {
  let message;
  try {
    message = JSON.parse(frame);
  } catch {
    message = {};
  }
  const id = isRecord(message) && typeof message["id"] === "number" ? message["id"] : undefined;
  return { message, id };
}
function httpErrorResponse(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
/** Best-effort JSON parse; undefined for non-JSON (dropped, not thrown). */
function safeParse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
/**
 * Parse an SSE body into its `data` payloads. Fields are grouped per event
 * (blank-line separated); multi-line `data:` fields rejoin with `\n`. Comment
 * lines (`:` prefix) and non-data fields are ignored.
 */
export function parseSseData(text) {
  const events = [];
  let dataLines = [];
  const flush = () => {
    if (dataLines.length > 0) {
      events.push(dataLines.join("\n"));
      dataLines = [];
    }
  };
  for (const rawLine of text.split(/\r?\n/)) {
    if (rawLine === "") {
      flush();
      continue;
    }
    if (rawLine.startsWith(":")) continue;
    const colon = rawLine.indexOf(":");
    const field = colon === -1 ? rawLine : rawLine.slice(0, colon);
    if (field !== "data") continue;
    let value = colon === -1 ? "" : rawLine.slice(colon + 1);
    if (value.startsWith(" ")) value = value.slice(1);
    dataLines.push(value);
  }
  flush();
  return events;
}
/**
 * MCP streamable-http transport: each JSON-RPC frame is one HTTP POST, parsed
 * back from a JSON or `text/event-stream` reply into JSON-RPC frames. Session
 * id and bearer are both read/echoed fresh per request (rotation-safe).
 */
export function createHttpTransport(config) {
  const fetchImpl = config.fetchImpl ?? fetch;
  const dataListeners = [];
  const closeListeners = [];
  let sessionId;
  let closed = false;
  const emit = (chunk) => {
    for (const listener of dataListeners) listener(chunk);
  };
  const post = async (outgoing) => {
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": PROTOCOL_VERSION,
      ...config.headers,
    };
    // Prefer an audience-bound bearer (RFC 8707). A configured `getBoundToken`
    // fully owns auth, with no fallback to unbound `getToken` on a mismatch
    // (the binding would be pointless); without it, the legacy path stands.
    if (config.getBoundToken !== undefined) {
      // The `?? config.url` fallback is path-preserving and thus strict: an
      // origin-audienced token is withheld (401) unless `resource` is set to the
      // token's real audience. Fail-closed by design — see the `resource` field.
      const boundAuth = bearerForResource(config.getBoundToken(), config.resource ?? config.url);
      if (boundAuth !== undefined) headers["Authorization"] = boundAuth;
    } else {
      const token = config.getToken?.();
      if (token !== undefined && token !== "") headers["Authorization"] = `Bearer ${token}`;
    }
    if (sessionId !== undefined) headers["Mcp-Session-Id"] = sessionId;
    const response = await fetchImpl(config.url, {
      method: "POST",
      headers,
      body: JSON.stringify(outgoing.message),
    });
    const issued = response.headers.get("mcp-session-id");
    if (issued !== null && issued !== "") sessionId = issued;
    // Notifications carry no id: the server replies 202 with no body.
    if (outgoing.id === undefined) return;
    if (!response.ok) {
      emit(encodeMessage(httpErrorResponse(outgoing.id, -32001, `MCP HTTP ${response.status}`)));
      return;
    }
    const deliver = (payload) => {
      const parsed = safeParse(payload);
      if (parsed !== undefined) emit(`${JSON.stringify(parsed)}\n`);
    };
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream")) {
      deliver(await response.text());
      return;
    }
    // Stream SSE events as they arrive: the spec says a server SHOULD close
    // the stream after the response, but one that holds it open (keep-alives)
    // must not stall the reply behind the connection's eventual close.
    const body = response.body;
    if (body === null) {
      for (const payload of parseSseData(await response.text())) deliver(payload);
      return;
    }
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      for (;;) {
        const boundary = /\r?\n\r?\n/.exec(buffer);
        if (boundary === null) break;
        const block = buffer.slice(0, boundary.index);
        buffer = buffer.slice(boundary.index + boundary[0].length);
        for (const payload of parseSseData(`${block}\n`)) deliver(payload);
      }
    }
    buffer += decoder.decode();
    for (const payload of parseSseData(buffer)) deliver(payload);
  };
  return {
    send(frame) {
      if (closed) return;
      const outgoing = parseOutgoing(frame);
      post(outgoing).catch((error) => {
        if (outgoing.id !== undefined) {
          emit(encodeMessage(httpErrorResponse(outgoing.id, -32000, errorMessage(error))));
        }
      });
    },
    onData(listener) {
      dataListeners.push(listener);
    },
    onClose(listener) {
      closeListeners.push(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const listener of closeListeners) listener();
    },
  };
}
