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
import { RpcClientCommands, type RpcCommandBody } from "./rpc-client-commands.ts";

export type { ModelInfo } from "./rpc-client-commands.ts";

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

// ============================================================================
// RPC Client
// ============================================================================

export class RpcClient extends RpcClientCommands {
  private process: ChildProcess | null = null;
  private stopReadingStdout: (() => void) | null = null;
  private eventListeners: RpcEventListener[] = [];
  private pendingRequests: Map<
    string,
    { resolve: (response: RpcResponse) => void; reject: (error: Error) => void }
  > = new Map();
  private requestId = 0;
  private stderr = "";
  private exitError: Error | null = null;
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
      this.exitError = error;
      this.rejectPendingRequests(error);
    });
    childProcess.once("error", (error) => {
      if (this.process !== childProcess) return;
      const processError = new Error(
        `Agent process error: ${error.message}. Stderr: ${this.stderr}`,
      );
      this.exitError = processError;
      this.rejectPendingRequests(processError);
    });
    childProcess.stdin?.on("error", (error) => {
      if (this.process !== childProcess) return;
      const stdinError =
        this.exitError ??
        new Error(`Agent process stdin error: ${error.message}. Stderr: ${this.stderr}`);
      this.exitError = stdinError;
      this.rejectPendingRequests(stdinError);
    });

    // Set up strict JSONL reader for stdout.
    const stdout = childProcess.stdout;
    if (!stdout) {
      const error = new Error("Agent process stdout is unavailable");
      this.exitError = error;
      this.rejectPendingRequests(error);
      throw error;
    }
    this.stopReadingStdout = attachJsonlLineReader(stdout, (line) => {
      this.handleLine(line);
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
    if (!this.process) return;

    this.stopReadingStdout?.();
    this.stopReadingStdout = null;
    this.process.kill("SIGTERM");

    // Wait for process to exit (or force-kill after the grace period)
    const exited = new Promise<void>((resolve) => {
      this.process?.once("exit", () => resolve());
    });
    const forceKill = new Promise<void>((resolve) => {
      const timeout = setTimeout(() => {
        this.process?.kill("SIGKILL");
        resolve();
      }, 1000);
      this.process?.once("exit", () => clearTimeout(timeout));
    });
    await Promise.race([exited, forceKill]);

    this.process = null;
    this.pendingRequests.clear();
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
        reject(new Error(`Timeout waiting for agent to become idle. Stderr: ${this.stderr}`));
      }, timeout);

      const unsubscribe = this.onEvent((event) => {
        if (event.type === "agent_settled") {
          clearTimeout(timer);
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
        reject(new Error(`Timeout collecting events. Stderr: ${this.stderr}`));
      }, timeout);

      const unsubscribe = this.onEvent((event) => {
        events.push(event);
        if (event.type === "agent_settled") {
          clearTimeout(timer);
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
    try {
      const data = JSON.parse(line);

      // Check if it's a response to a pending request
      if (data.type === "response" && data.id) {
        const pending = this.pendingRequests.get(data.id);
        if (pending !== undefined) {
          this.pendingRequests.delete(data.id);
          pending.resolve(data as RpcResponse);
        }
        return;
      }

      // Otherwise it's an event
      for (const listener of this.eventListeners) {
        listener(data as AgentSessionEvent);
      }
    } catch {
      // Ignore non-JSON lines
    }
  }

  private createProcessExitError(code: number | null, signal: NodeJS.Signals | null): Error {
    return new Error(
      `Agent process exited (code=${code} signal=${signal}). Stderr: ${this.stderr}`,
    );
  }

  private rejectPendingRequests(error: Error): void {
    for (const pending of this.pendingRequests.values()) {
      pending.reject(error);
    }
    this.pendingRequests.clear();
  }

  protected async send(command: RpcCommandBody): Promise<RpcResponse> {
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
      this.exitError = error;
      throw error;
    }
    if (stdin.destroyed || !stdin.writable) {
      const error = new Error(`Agent process stdin is not writable. Stderr: ${this.stderr}`);
      this.exitError = error;
      throw error;
    }

    const id = `req_${++this.requestId}`;
    const fullCommand = { ...command, id } as RpcCommand;

    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pendingRequests.delete(id);
        reject(
          new Error(`Timeout waiting for response to ${command.type}. Stderr: ${this.stderr}`),
        );
      }, 30000);

      this.pendingRequests.set(id, {
        resolve: (response) => {
          clearTimeout(timeout);
          resolve(response);
        },
        reject: (error) => {
          clearTimeout(timeout);
          reject(error);
        },
      });

      try {
        stdin.write(serializeJsonLine(fullCommand));
      } catch (error: unknown) {
        const writeError = error instanceof Error ? error : new Error(String(error));
        const pending = this.pendingRequests.get(id);
        this.pendingRequests.delete(id);
        pending?.reject(writeError);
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
