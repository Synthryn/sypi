/**
 * jardopi-mcp/rpc — JSON-RPC 2.0 codec for MCP's stdio transport.
 *
 * MCP's stdio transport frames each JSON-RPC message as ONE line of JSON
 * terminated by a newline (newline-delimited JSON / NDJSON), and forbids
 * embedded newlines inside a message. `JSON.stringify` already escapes any
 * `\n` inside string values, so a serialized message is always a single line —
 * that is the whole reason NDJSON works here (unlike LSP's `Content-Length:`
 * framing, which MCP does not use for stdio). This module is pure: no I/O, no
 * subprocess — just encode/decode, unit-tested by round-trip.
 */

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id: number;
  method: string;
  params?: unknown;
}

export interface JsonRpcNotification {
  jsonrpc: "2.0";
  method: string;
  params?: unknown;
}

export interface JsonRpcSuccess {
  jsonrpc: "2.0";
  id: number;
  result: unknown;
}

export interface JsonRpcErrorObject {
  code: number;
  message: string;
  data?: unknown;
}

export interface JsonRpcFailure {
  jsonrpc: "2.0";
  id: number | null;
  error: JsonRpcErrorObject;
}

export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

/** Serialize a JSON-RPC message as a single NDJSON frame (one line + `\n`). */
export function encodeMessage(message: JsonRpcMessage): string {
  return `${JSON.stringify(message)}\n`;
}

/** True when a decoded message is a response (carries `result` or `error`). */
export function isResponse(message: JsonRpcMessage): message is JsonRpcResponse {
  return "id" in message && ("result" in message || "error" in message);
}

/** True when a response carries an error object rather than a result. */
export function isFailure(message: JsonRpcResponse): message is JsonRpcFailure {
  return "error" in message;
}

function parseFrame(line: string): JsonRpcMessage | undefined {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return undefined; // non-JSON noise (a server may leak diagnostics onto stdout)
  }
  if (typeof value === "object" && value !== null && "jsonrpc" in value) {
    return value as JsonRpcMessage;
  }
  return undefined;
}

/**
 * Streaming NDJSON decoder. Feed it arbitrary stdout chunks (a message may be
 * split across chunks, or several may arrive in one) and it returns each
 * complete message as its newline boundary is reached. Unparseable lines are
 * dropped rather than throwing.
 */
export class MessageDecoder {
  private buffer = "";

  push(chunk: string): JsonRpcMessage[] {
    this.buffer += chunk;
    const messages: JsonRpcMessage[] = [];
    let newline = this.buffer.indexOf("\n");
    while (newline !== -1) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line !== "") {
        const message = parseFrame(line);
        if (message !== undefined) messages.push(message);
      }
      newline = this.buffer.indexOf("\n");
    }
    return messages;
  }
}
