import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import type {
  AgentSessionEvent,
  RpcCommand,
  RpcExtensionUIRequest,
  RpcExtensionUIResponse,
  RpcResponse,
} from "@synthryn/sypi-coding-agent";
import { isBunBinary } from "./config.ts";

interface PendingRequest {
  resolve(response: RpcResponse): void;
  reject(error: Error): void;
}

const require = createRequire(import.meta.url);

/** Grace given to SIGTERM before SIGKILL, and again before giving up on it. */
const TERMINATE_TIMEOUT_MS = 5_000;

/**
 * The child's stderr is kept only to explain a crash, so a long-lived chatty
 * instance must not grow it without bound. The newest output is the part that
 * explains an exit, so that is the end kept.
 */
const MAX_STDERR_BUFFER_LENGTH = 64 * 1024;

interface TerminableProcess {
  kill(signal: NodeJS.Signals): boolean;
  once(event: "exit" | "error", listener: () => void): unknown;
  off(event: "exit" | "error", listener: () => void): unknown;
}

export function capStderrBuffer(buffer: string, chunk: string): string {
  const combined = buffer + chunk;
  return combined.length <= MAX_STDERR_BUFFER_LENGTH
    ? combined
    : combined.slice(combined.length - MAX_STDERR_BUFFER_LENGTH);
}

/**
 * Stop a child and resolve once it is gone or unreachable. A child can trap
 * SIGTERM, and a child that failed to spawn emits `error` without ever
 * emitting `exit`, so both events settle the wait and both are attached before
 * the signal is sent. Nothing here may outlive its timeouts: this is awaited by
 * `stopInstance`, and through it by server shutdown.
 */
export function terminateChildProcess(
  child: TerminableProcess,
  timeoutMs: number = TERMINATE_TIMEOUT_MS,
): Promise<void> {
  // The executor runs synchronously, so `settle` is assigned before anything
  // below can reach it.
  let settle: (() => void) | undefined;
  const terminated = new Promise<void>((resolve) => {
    settle = resolve;
  });

  let timer: NodeJS.Timeout | undefined;
  const finish = (): void => {
    if (timer) {
      clearTimeout(timer);
    }
    child.off("exit", finish);
    child.off("error", finish);
    settle?.();
  };

  child.once("exit", finish);
  child.once("error", finish);
  timer = setTimeout(() => {
    // SIGTERM can be trapped, SIGKILL cannot. A child still running after that
    // cannot be reaped from here, and waiting on it would pin shutdown open.
    child.kill("SIGKILL");
    timer = setTimeout(finish, timeoutMs);
  }, timeoutMs);
  child.kill("SIGTERM");

  return terminated;
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error));
}

export class RpcProcessInstance {
  readonly process: ChildProcess;

  private exited = false;
  private nextRequestId = 0;
  private stdoutBuffer = "";
  private stderrBuffer = "";
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly eventListeners = new Set<(event: AgentSessionEvent) => void>();
  private readonly exitListeners = new Set<(error?: Error) => void>();
  private uiRequestHandler: ((request: RpcExtensionUIRequest) => void) | undefined;

  constructor(options: { cwd: string }) {
    const rpcCommand = this.getSpawnCommand();
    this.process = spawn(rpcCommand.command, rpcCommand.args, {
      cwd: options.cwd,
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    if (!this.process.stdin || !this.process.stdout) {
      throw new Error("Failed to create RPC process stdio");
    }
    this.attachListeners();
  }

  private getSpawnCommand(): { command: string; args: string[] } {
    if (isBunBinary) {
      return {
        command: join(
          dirname(process.execPath),
          process.platform === "win32" ? "sypi.exe" : "sypi",
        ),
        args: ["--mode", "rpc"],
      };
    }
    return {
      command: process.execPath,
      args: [require.resolve("@synthryn/sypi-coding-agent/rpc-entry")],
    };
  }

  private attachListeners(): void {
    this.process.stdout?.setEncoding("utf8");
    this.process.stdout?.on("data", (chunk: string) => {
      this.stdoutBuffer += chunk;
      while (true) {
        const newlineIndex = this.stdoutBuffer.indexOf("\n");
        if (newlineIndex === -1) {
          break;
        }
        const line = this.stdoutBuffer.slice(0, newlineIndex).trim();
        this.stdoutBuffer = this.stdoutBuffer.slice(newlineIndex + 1);
        if (!line) {
          continue;
        }
        this.handleLine(line);
      }
    });

    this.process.stderr?.setEncoding("utf8");
    this.process.stderr?.on("data", (chunk: string) => {
      this.stderrBuffer = capStderrBuffer(this.stderrBuffer, chunk);
    });

    this.process.once("error", (error) => {
      this.exited = true;
      const wrapped = new Error(
        `RPC process error: ${error.message}. Stderr: ${this.stderrBuffer}`,
      );
      this.rejectAllPending(wrapped);
      this.notifyExit(wrapped);
    });

    this.process.once("exit", (code, signal) => {
      this.exited = true;
      const error = new Error(
        `RPC process exited (code=${code} signal=${signal}). Stderr: ${this.stderrBuffer}`,
      );
      this.rejectAllPending(error);
      this.notifyExit(error);
    });
  }

  private handleLine(line: string): void {
    let parsed: { type?: string; id?: string };
    try {
      parsed = JSON.parse(line) as { type?: string; id?: string };
    } catch (error) {
      if (error instanceof SyntaxError) {
        process.stderr.write(`Skipping malformed RPC output line: ${line}\n`);
        return;
      }
      throw error;
    }
    switch (parsed.type) {
      case "response": {
        if (!parsed.id) {
          return;
        }
        const pending = this.pendingRequests.get(parsed.id);
        if (!pending) {
          return;
        }
        this.pendingRequests.delete(parsed.id);
        pending.resolve(parsed as RpcResponse);
        return;
      }

      case "extension_ui_request": {
        this.uiRequestHandler?.(parsed as RpcExtensionUIRequest);
        return;
      }

      default: {
        for (const listener of this.eventListeners) {
          listener(parsed as AgentSessionEvent);
        }
      }
    }
  }

  private rejectAllPending(error: Error): void {
    for (const [id, pending] of this.pendingRequests) {
      this.pendingRequests.delete(id);
      pending.reject(error);
    }
  }

  private notifyExit(error?: Error): void {
    for (const listener of this.exitListeners) {
      listener(error);
    }
  }

  send(command: RpcCommand): Promise<RpcResponse> {
    if (this.exited) {
      throw new Error(`RPC process is not running. Stderr: ${this.stderrBuffer}`);
    }
    const id = command.id ?? `server_${++this.nextRequestId}_${randomUUID()}`;
    const fullCommand = { ...command, id };
    return new Promise<RpcResponse>((resolve, reject) => {
      this.pendingRequests.set(id, { resolve, reject });
      this.process.stdin?.write(`${JSON.stringify(fullCommand)}\n`, (error) => {
        if (!error) {
          return;
        }
        this.pendingRequests.delete(id);
        reject(toError(error));
      });
    });
  }

  handleUiResponse(response: RpcExtensionUIResponse): void {
    if (this.exited) {
      return;
    }
    this.process.stdin?.write(`${JSON.stringify(response)}\n`);
  }

  setUiRequestHandler(handler?: (request: RpcExtensionUIRequest) => void): void {
    this.uiRequestHandler = handler;
  }

  onEvent(listener: (event: AgentSessionEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  onExit(listener: (error?: Error) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  async dispose(): Promise<void> {
    this.uiRequestHandler = undefined;
    this.rejectAllPending(new Error("RPC process disposed"));
    if (this.exited) {
      return;
    }
    await terminateChildProcess(this.process);
    this.exited = true;
  }
}

export function createRpcProcessInstance(options: { cwd: string }): RpcProcessInstance {
  return new RpcProcessInstance(options);
}
