/**
 * jardopi-mcp/client — a minimal MCP client over an injectable transport.
 *
 * Speaks the small slice of MCP jardopi needs: `initialize` (+ the
 * `notifications/initialized` handshake), `tools/list`, and `tools/call`.
 * All I/O goes through the `McpTransport` seam, so tests drive it with an
 * in-memory fake server and no real subprocess. The default production
 * transport (`spawnStdioTransport`) speaks to a real MCP server over its
 * stdin/stdout using the NDJSON codec in `./rpc.ts`.
 */
import { spawn } from "node:child_process";
import { encodeMessage, isFailure, isResponse, MessageDecoder } from "./rpc.ts";
import type { JsonRpcMessage } from "./rpc.ts";

/** MCP protocol revision this client advertises during `initialize`. */
export const PROTOCOL_VERSION = "2024-11-05";

const DEFAULT_TIMEOUT_MS = 15_000;

/**
 * Transport seam: a duplex byte pipe to one MCP server. `send` writes an
 * already-encoded NDJSON frame; `onData` delivers raw stdout chunks (framing
 * is the client's job, via MessageDecoder); `onClose` fires when the pipe ends.
 */
export interface McpTransport {
  send(frame: string): void;
  onData(listener: (chunk: string) => void): void;
  onClose(listener: () => void): void;
  close(): void;
}

/** Config for spawning a stdio MCP server subprocess. */
export interface SpawnConfig {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/** One tool as reported by an MCP server's `tools/list`. */
export interface McpToolDefinition {
  name: string;
  description?: string;
  /** JSON Schema for the tool's arguments (surfaced to the model verbatim). */
  inputSchema?: unknown;
}

/** A single content block returned by `tools/call`. */
export interface McpContentBlock {
  type: string;
  text?: string;
  [key: string]: unknown;
}

/** Result of an MCP `tools/call`. */
export interface McpToolCallResult {
  content: McpContentBlock[];
  isError: boolean;
}

/** Error carrying a JSON-RPC error code from an MCP server. */
export class McpError extends Error {
  readonly code: number;

  constructor(code: number, message: string) {
    super(message);
    this.name = "McpError";
    this.code = code;
  }
}

export interface McpClientOptions {
  clientName?: string;
  clientVersion?: string;
  timeoutMs?: number;
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function extractTools(result: unknown): McpToolDefinition[] {
  if (!isRecord(result) || !Array.isArray(result["tools"])) return [];
  const tools: McpToolDefinition[] = [];
  for (const entry of result["tools"]) {
    if (!isRecord(entry)) continue;
    const name = entry["name"];
    if (typeof name !== "string" || name === "") continue;
    const tool: McpToolDefinition = { name };
    if (typeof entry["description"] === "string") tool.description = entry["description"];
    if (entry["inputSchema"] !== undefined) tool.inputSchema = entry["inputSchema"];
    tools.push(tool);
  }
  return tools;
}

function extractCallResult(result: unknown): McpToolCallResult {
  const blocks: McpContentBlock[] = [];
  let isError = false;
  if (isRecord(result)) {
    if (result["isError"] === true) isError = true;
    const content = result["content"];
    if (Array.isArray(content)) {
      for (const block of content) {
        if (!isRecord(block) || typeof block["type"] !== "string") continue;
        blocks.push(block as McpContentBlock);
      }
    }
  }
  return { content: blocks, isError };
}

export class McpClient {
  private readonly transport: McpTransport;
  private readonly decoder = new MessageDecoder();
  private readonly pending = new Map<number, PendingRequest>();
  private readonly clientName: string;
  private readonly clientVersion: string;
  private readonly timeoutMs: number;
  private nextId = 1;
  private closed = false;

  constructor(transport: McpTransport, options?: McpClientOptions) {
    this.transport = transport;
    this.clientName = options?.clientName ?? "jardopi-mcp";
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
  async initialize(): Promise<void> {
    await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: this.clientName, version: this.clientVersion },
    });
    this.notify("notifications/initialized", {});
  }

  /** List the tools the server exposes. */
  async listTools(): Promise<McpToolDefinition[]> {
    return extractTools(await this.request("tools/list", {}));
  }

  /** Invoke a tool by name with the given arguments. */
  async callTool(name: string, args: unknown): Promise<McpToolCallResult> {
    return extractCallResult(await this.request("tools/call", { name, arguments: args ?? {} }));
  }

  /** Reject all in-flight requests and terminate the transport. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.failAll(new Error("MCP client closed"));
    this.transport.close();
  }

  private receive(chunk: string): void {
    for (const message of this.decoder.push(chunk)) {
      this.dispatch(message);
    }
  }

  private dispatch(message: JsonRpcMessage): void {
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

  private request(method: string, params: unknown): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("MCP client closed"));
    const id = this.nextId;
    this.nextId += 1;
    return new Promise<unknown>((resolve, reject) => {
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

  private notify(method: string, params: unknown): void {
    if (this.closed) return;
    this.transport.send(encodeMessage({ jsonrpc: "2.0", method, params }));
  }

  private failAll(error: Error): void {
    for (const waiter of this.pending.values()) waiter.reject(error);
    this.pending.clear();
  }
}

/**
 * Production transport: spawn an MCP server subprocess and pipe JSON-RPC over
 * its stdin/stdout. Never used by tests (they inject a fake); it only needs to
 * stay type-clean. A spawn failure surfaces as an `onClose` so the client
 * rejects its pending handshake instead of hanging.
 */
export function spawnStdioTransport(config: SpawnConfig): McpTransport {
  const child = spawn(config.command, config.args, {
    stdio: ["pipe", "pipe", "pipe"],
    env: config.env === undefined ? process.env : { ...process.env, ...config.env },
  });
  const dataListeners: Array<(chunk: string) => void> = [];
  const closeListeners: Array<() => void> = [];
  const emitClose = (): void => {
    for (const listener of closeListeners) listener();
  };
  child.stdout?.on("data", (chunk: Buffer): void => {
    const text = chunk.toString("utf8");
    for (const listener of dataListeners) listener(text);
  });
  child.on("close", emitClose);
  child.on("error", emitClose);
  return {
    send(frame: string): void {
      child.stdin?.write(frame);
    },
    onData(listener: (chunk: string) => void): void {
      dataListeners.push(listener);
    },
    onClose(listener: () => void): void {
      closeListeners.push(listener);
    },
    close(): void {
      child.kill();
    },
  };
}
