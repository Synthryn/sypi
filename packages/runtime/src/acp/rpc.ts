import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";
import { isRecord } from "../../../protocol/src/value-guards.ts";

/** One frame is one line; a peer that never ends a line cannot grow memory without bound. */
const MAX_FRAME_BYTES = 16 * 1024 * 1024;

/** A JSON-RPC error answer, from the peer or raised by a local handler. */
export class RpcError extends Error {
  readonly code: number;
  constructor(code: number, message: string) {
    super(message);
    this.name = "RpcError";
    this.code = code;
  }
}

export const METHOD_NOT_FOUND = -32601;
export const INVALID_PARAMS = -32602;
export const INTERNAL_ERROR = -32603;

interface Pending {
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
}

export interface RpcHandlers {
  /** Answers a request from the peer; throw an `RpcError` to refuse it. */
  readonly request: (method: string, params: unknown, id: number | string) => Promise<unknown>;
  readonly notification: (method: string, params: unknown) => void;
  /** Runs in the same tick the successful answer to the request with these `params` is written. */
  readonly replied?: (params: unknown) => void;
  /** The stream ended or broke; every request still waiting has been rejected. */
  readonly closed: (error: Error) => void;
}

/** Newline-delimited JSON-RPC 2.0 over a pair of byte streams, both directions. */
export class RpcPeer {
  readonly #output: Writable;
  readonly #handlers: RpcHandlers;
  readonly #pending = new Map<number, Pending>();
  #next = 1;
  #closed: Error | undefined;

  constructor(input: Readable, output: Writable, handlers: RpcHandlers) {
    this.#output = output;
    this.#handlers = handlers;
    const decoder = new StringDecoder("utf8");
    let buffer = "";
    input.on("data", (chunk: Buffer) => {
      buffer += decoder.write(chunk);
      for (let end = buffer.indexOf("\n"); end >= 0; end = buffer.indexOf("\n")) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (line !== "") this.#receive(line);
      }
      if (Buffer.byteLength(buffer) > MAX_FRAME_BYTES) this.close(new Error("ACP frame too large"));
    });
    input.on("end", () => this.close(new Error("ACP agent closed its output")));
    input.on("error", (error) => this.close(error));
    output.on("error", (error) => this.close(error));
  }

  request<T>(method: string, params: unknown, signal?: AbortSignal): Promise<T> {
    if (this.#closed) return Promise.reject(this.#closed);
    const id = this.#next++;
    return new Promise<T>((resolve, reject) => {
      const abort = () => {
        this.#pending.delete(id);
        reject(new Error("ACP request cancelled"));
      };
      if (signal?.aborted) return abort();
      signal?.addEventListener("abort", abort, { once: true });
      this.#pending.set(id, {
        resolve: (value) => {
          signal?.removeEventListener("abort", abort);
          resolve(value as T);
        },
        reject: (error) => {
          signal?.removeEventListener("abort", abort);
          reject(error);
        },
      });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method: string, params: unknown): void {
    if (!this.#closed) this.#write({ jsonrpc: "2.0", method, params });
  }

  close(error: Error = new Error("ACP connection closed")): void {
    if (this.#closed) return;
    this.#closed = error;
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    this.#handlers.closed(error);
  }

  #write(frame: Record<string, unknown>): void {
    try {
      this.#output.write(`${JSON.stringify(frame)}\n`);
    } catch (error) {
      this.close(error instanceof Error ? error : new Error("ACP write failed"));
    }
  }

  #receive(line: string): void {
    let frame: unknown;
    try {
      frame = JSON.parse(line);
    } catch {
      return;
    }
    if (!isRecord(frame)) return;
    const { id, method } = frame;
    if (typeof method === "string") {
      if (id === undefined || id === null) {
        this.#handlers.notification(method, frame["params"]);
      } else if (typeof id === "number" || typeof id === "string") {
        void this.#answer(id, method, frame["params"]);
      }
      return;
    }
    if (typeof id !== "number") return;
    const pending = this.#pending.get(id);
    if (!pending) return;
    this.#pending.delete(id);
    const error = frame["error"];
    if (isRecord(error))
      pending.reject(
        new RpcError(
          typeof error["code"] === "number" ? error["code"] : INTERNAL_ERROR,
          typeof error["message"] === "string" ? error["message"] : "ACP request failed",
        ),
      );
    else pending.resolve(frame["result"]);
  }

  async #answer(id: number | string, method: string, params: unknown): Promise<void> {
    let result: unknown;
    try {
      result = await this.#handlers.request(method, params, id);
    } catch (error) {
      const code = error instanceof RpcError ? error.code : INTERNAL_ERROR;
      const message = error instanceof RpcError ? error.message : "request failed";
      this.#write({ jsonrpc: "2.0", id, error: { code, message } });
      return;
    }
    this.#write({ jsonrpc: "2.0", id, result: result ?? null });
    this.#handlers.replied?.(params);
  }
}
