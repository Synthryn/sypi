/**
 * RPC Client for programmatic access to the coding agent.
 *
 * Spawns the agent in RPC mode and provides a typed API for all operations.
 */

import { type ChildProcess, spawn } from "node:child_process";
import type { ImageContent } from "@synthryn/sypi-ai";
import type { AgentSessionEvent } from "../../core/agent-session.ts";
import { attachJsonlLineReader, serializeJsonLine } from "./jsonl.ts";
import type { RpcCommand, RpcResponse } from "./rpc-types.ts";
import {
  RpcClientCommands,
  type RpcCommandBody,
  type RpcRequestOptions,
} from "./rpc-client-commands.ts";

export type { ModelInfo } from "./rpc-client-commands.ts";

export type RpcClientErrorCode = "request_aborted" | "transport_closed" | "transport_error";

export class RpcClientError extends Error {
  readonly code: RpcClientErrorCode;

  constructor(message: string, code: RpcClientErrorCode, options?: ErrorOptions) {
    super(message, options);
    this.name = "RpcClientError";
    this.code = code;
  }
}

export class RpcRequestAbortedError extends RpcClientError {
  constructor(reason?: unknown) {
    const text =
      reason === undefined
        ? undefined
        : reason instanceof Error
          ? reason.message
          : typeof reason === "string"
            ? reason
            : (JSON.stringify(reason) ?? "unknown reason");
    super(
      text === undefined ? "RPC request aborted" : `RPC request aborted: ${text}`,
      "request_aborted",
      reason === undefined ? undefined : { cause: reason },
    );
    this.name = "RpcRequestAbortedError";
  }
}

export class RpcTransportClosedError extends RpcClientError {
  constructor(message = "RPC transport closed") {
    super(message, "transport_closed");
    this.name = "RpcTransportClosedError";
  }
}

export class RpcTransportError extends RpcClientError {
  constructor(message: string, cause?: unknown) {
    super(message, "transport_error", cause === undefined ? undefined : { cause });
    this.name = "RpcTransportError";
  }
}

// ============================================================================
// Types
// ============================================================================

export interface RpcClientOptions {
  /** Path to the CLI entry point (default: searches for dist/cli.js) */
  cliPath?: string;
  /** Working directory for the agent */
  cwd?: string;
  /** Environment variables */
  env?: Record<string, string>;
  /** Provider to use */
  provider?: string;
  /** Model ID to use */
  model?: string;
  /** Additional CLI arguments */
  args?: string[];
}

export type RpcEventListener = (event: AgentSessionEvent) => void;
export type RpcErrorListener = (error: RpcClientError) => void;

// ============================================================================
// RPC Client
// ============================================================================

export class RpcClient extends RpcClientCommands {
  private process: ChildProcess | null = null;
  private stopReadingStdout: (() => void) | null = null;
  private eventListeners: RpcEventListener[] = [];
  private errorListeners: RpcErrorListener[] = [];
  private pendingRequests: Map<
    string,
    { resolve: (response: RpcResponse) => void; reject: (error: Error) => void }
  > = new Map();
  private requestId = 0;
  private stderr = "";
  private exitError: RpcClientError | null = null;
  private options: RpcClientOptions;

  constructor(options: RpcClientOptions = {}) {
    super();
    this.options = options;
  }

  /**
   * Start the RPC agent process.
   */
  async start(): Promise<void> {
    if (this.process) {
      throw new Error("Client already started");
    }

    this.exitError = null;

    const cliPath = this.options.cliPath ?? "dist/cli.js";
    const args = ["--mode", "rpc"];

    if (this.options.provider) {
      args.push("--provider", this.options.provider);
    }
    if (this.options.model) {
      args.push("--model", this.options.model);
    }
    if (this.options.args) {
      args.push(...this.options.args);
    }

    const childProcess = spawn("node", [cliPath, ...args], {
      cwd: this.options.cwd,
      env: { ...process.env, ...this.options.env },
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.process = childProcess;

    // Collect stderr for debugging
    childProcess.stderr?.on("data", (data) => {
      this.stderr += data.toString();
      process.stderr.write(data);
    });

    childProcess.once("exit", (code, signal) => {
      if (this.process !== childProcess) return;
      const error = this.createProcessExitError(code, signal);
      this.failTransport(error, childProcess);
    });
    childProcess.once("error", (error) => {
      if (this.process !== childProcess) return;
      const processError = new Error(
        `Agent process error: ${error.message}. Stderr: ${this.stderr}`,
      );
      this.failTransport(new RpcTransportError(processError.message, error), childProcess);
    });
    childProcess.stdin?.on("error", (error) => {
      if (this.process !== childProcess) return;
      const stdinError =
        this.exitError ??
        new Error(`Agent process stdin error: ${error.message}. Stderr: ${this.stderr}`);
      this.failTransport(
        stdinError instanceof RpcClientError
          ? stdinError
          : new RpcTransportError(stdinError.message, error),
        childProcess,
      );
    });

    // Set up strict JSONL reader for stdout.
    const stdout = childProcess.stdout;
    if (!stdout) {
      const error = new RpcTransportError("Agent process stdout is unavailable");
      this.failTransport(error, childProcess);
      throw error;
    }
    this.stopReadingStdout = attachJsonlLineReader(stdout, (line) => this.handleLine(line), {
      onEnd: () => {
        setTimeout(() => {
          if (this.process === childProcess && childProcess.exitCode === null) {
            this.failTransport(new RpcTransportClosedError("RPC stdout closed"), childProcess);
          }
        }, 100);
      },
      onError: (error) =>
        this.failTransport(new RpcTransportError("RPC stdout failed", error), childProcess),
    });

    // Wait a moment for process to initialize
    await new Promise((resolve) => setTimeout(resolve, 100));

    if (this.process.exitCode !== null) {
      const error =
        this.exitError ??
        this.createProcessExitError(this.process.exitCode, this.process.signalCode);
      this.exitError = error;
      throw error;
    }
  }

  /**
   * Stop the RPC agent process.
   */
  async stop(): Promise<void> {
    const childProcess = this.process;
    if (!childProcess) return;

    this.stopReadingStdout?.();
    this.stopReadingStdout = null;
    this.failTransport(new RpcTransportClosedError("RPC client stopped"), childProcess);

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      let forceTimer: ReturnType<typeof setTimeout> | undefined;
      const settle = (error?: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(graceTimer);
        if (forceTimer !== undefined) clearTimeout(forceTimer);
        childProcess.off("exit", onExit);
        childProcess.off("error", onError);
        if (error) reject(error);
        else resolve();
      };
      const onExit = () => settle();
      const onError = (error: Error) =>
        settle(new RpcTransportError("RPC process teardown failed", error));
      const graceTimer = setTimeout(() => {
        try {
          childProcess.kill("SIGKILL");
        } catch (error: unknown) {
          settle(new RpcTransportError("RPC process force-kill failed", error));
          return;
        }
        forceTimer = setTimeout(
          () => settle(new RpcTransportError("RPC process did not exit after force-kill")),
          1000,
        );
      }, 1000);
      childProcess.once("exit", onExit);
      childProcess.once("error", onError);
      if (childProcess.exitCode !== null || childProcess.signalCode !== null) {
        settle();
        return;
      }
      try {
        childProcess.kill("SIGTERM");
      } catch (error: unknown) {
        settle(new RpcTransportError("RPC process termination failed", error));
      }
    });

    this.process = null;
  }

  /**
   * Subscribe to agent events.
   */
  onEvent(listener: RpcEventListener): () => void {
    this.eventListeners.push(listener);
    return () => {
      const index = this.eventListeners.indexOf(listener);
      if (index !== -1) {
        this.eventListeners.splice(index, 1);
      }
    };
  }

  onError(listener: RpcErrorListener): () => void {
    this.errorListeners.push(listener);
    return () => {
      const index = this.errorListeners.indexOf(listener);
      if (index !== -1) this.errorListeners.splice(index, 1);
    };
  }

  /**
   * Get collected stderr output (useful for debugging).
   */
  getStderr(): string {
    return this.stderr;
  }

  // =========================================================================
  // Helpers
  // =========================================================================

  /**
   * Wait for agent to become idle (no streaming).
   * Resolves when agent_settled event is received.
   */
  waitForIdle(timeout = 60000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        unsubscribe();
        unsubscribeError();
        reject(new Error(`Timeout waiting for agent to become idle. Stderr: ${this.stderr}`));
      }, timeout);

      const unsubscribeError = this.onError((error) => {
        clearTimeout(timer);
        unsubscribe();
        unsubscribeError();
        reject(error);
      });
      const unsubscribe = this.onEvent((event) => {
        if (event.type === "agent_settled") {
          clearTimeout(timer);
          unsubscribeError();
          unsubscribe();
          resolve();
        }
      });
    });
  }

  /**
   * Collect events until agent becomes idle.
   */
  collectEvents(timeout = 60000): Promise<AgentSessionEvent[]> {
    return new Promise((resolve, reject) => {
      const events: AgentSessionEvent[] = [];
      const timer = setTimeout(() => {
        unsubscribe();
        unsubscribeError();
        reject(new Error(`Timeout collecting events. Stderr: ${this.stderr}`));
      }, timeout);

      const unsubscribeError = this.onError((error) => {
        clearTimeout(timer);
        unsubscribe();
        unsubscribeError();
        reject(error);
      });
      const unsubscribe = this.onEvent((event) => {
        events.push(event);
        if (event.type === "agent_settled") {
          clearTimeout(timer);
          unsubscribeError();
          unsubscribe();
          resolve(events);
        }
      });
    });
  }

  /**
   * Send prompt and wait for completion, returning all events.
   */
  async promptAndWait(
    message: string,
    images?: ImageContent[],
    timeout = 60000,
  ): Promise<AgentSessionEvent[]> {
    const eventsPromise = this.collectEvents(timeout);
    await this.prompt(message, images);
    return eventsPromise;
  }

  // =========================================================================
  // Internal
  // =========================================================================

  private handleLine(line: string): void {
    let data: unknown;
    try {
      data = JSON.parse(line);
    } catch {
      // Ignore non-JSON lines
      return;
    }

    if (typeof data !== "object" || data === null) return;
    const responseId = "id" in data ? data.id : undefined;
    if (
      "type" in data &&
      data.type === "response" &&
      (typeof responseId === "string" || typeof responseId === "number")
    ) {
      const pending = this.pendingRequests.get(String(responseId));
      if (pending !== undefined) {
        this.pendingRequests.delete(String(responseId));
        pending.resolve(data as RpcResponse);
      }
      return;
    }

    // Consumer callback failures must remain visible to the caller.
    for (const listener of this.eventListeners) {
      listener(data as AgentSessionEvent);
    }
  }

  private createProcessExitError(
    code: number | null,
    signal: NodeJS.Signals | null,
  ): RpcTransportError {
    return new RpcTransportError(
      `Agent process exited (code=${code} signal=${signal}). Stderr: ${this.stderr}`,
    );
  }

  private rejectPendingRequests(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  private failTransport(error: RpcClientError, childProcess?: ChildProcess): void {
    if (childProcess !== undefined && this.process !== childProcess) return;
    if (this.exitError !== null) return;
    this.exitError = error;
    this.rejectPendingRequests(error);
    for (const listener of this.errorListeners) listener(error);
  }

  protected async send(command: RpcCommandBody, options?: RpcRequestOptions): Promise<RpcResponse> {
    const childProcess = this.process;
    const stdin = childProcess?.stdin;
    if (!childProcess || !stdin) {
      throw new Error("Client not started");
    }
    if (this.exitError) {
      throw this.exitError;
    }
    if (childProcess.exitCode !== null) {
      const error = this.createProcessExitError(childProcess.exitCode, childProcess.signalCode);
      this.failTransport(error, childProcess);
      throw error;
    }
    if (stdin.destroyed || !stdin.writable) {
      const error = new RpcTransportError(
        `Agent process stdin is not writable. Stderr: ${this.stderr}`,
      );
      this.failTransport(error, childProcess);
      throw error;
    }

    const id = `req_${++this.requestId}`;
    const fullCommand = { ...command, id } as RpcCommand;

    return new Promise((resolve, reject) => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const signal = options?.signal;
      const onAbort = (): void => {
        if (!this.pendingRequests.delete(id)) return;
        if (timeout !== undefined) clearTimeout(timeout);
        signal?.removeEventListener("abort", onAbort);
        reject(new RpcRequestAbortedError(signal?.reason));
      };
      const detachAbort = (): void => signal?.removeEventListener("abort", onAbort);

      timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        detachAbort();
        reject(
          new Error(`Timeout waiting for response to ${command.type}. Stderr: ${this.stderr}`),
        );
      }, 30000);

      this.pendingRequests.set(id, {
        resolve: (response) => {
          if (timeout !== undefined) clearTimeout(timeout);
          detachAbort();
          resolve(response);
        },
        reject: (error) => {
          if (timeout !== undefined) clearTimeout(timeout);
          detachAbort();
          reject(error);
        },
      });

      if (signal?.aborted) {
        onAbort();
        return;
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }

      try {
        stdin.write(serializeJsonLine(fullCommand));
      } catch (error: unknown) {
        const writeError = new RpcTransportError(
          `RPC request write failed: ${error instanceof Error ? error.message : String(error)}`,
          error,
        );
        const pending = this.pendingRequests.get(id);
        this.pendingRequests.delete(id);
        detachAbort();
        pending?.reject(writeError);
        this.failTransport(writeError, childProcess);
      }
    });
  }

  protected getData(response: RpcResponse): unknown {
    if (!response.success) {
      const errorResponse = response as Extract<RpcResponse, { success: false }>;
      throw new Error(errorResponse.error);
    }
    // Type assertion: we trust response.data matches the command sent.
    // Each public method casts to the data shape its command returns.
    const successResponse = response as Extract<RpcResponse, { success: true; data: unknown }>;
    return successResponse.data;
  }
}
