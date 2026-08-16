import { constants } from "node:fs";
import { access as fsAccess } from "node:fs/promises";
import { spawn } from "node:child_process";
import { waitForChildProcess } from "../../utils/child-process.ts";
import {
  getShellConfig,
  getShellEnv,
  terminateProcessTree,
  trackDetachedChildPid,
  untrackDetachedChildPid,
} from "../../utils/shell.ts";

export const PROCESS_MAX_TIMEOUT_MS = 2_147_483_647;
const PROCESS_MAX_TIMEOUT_SECONDS = PROCESS_MAX_TIMEOUT_MS / 1000;

function resolveTimeoutMs(timeout: number | undefined): number | undefined {
  if (timeout === undefined) return undefined;
  if (!Number.isFinite(timeout) || timeout <= 0) {
    throw new Error("Invalid timeout: must be a finite number of seconds");
  }

  const timeoutMs = timeout * 1000;
  if (timeoutMs > PROCESS_MAX_TIMEOUT_MS) {
    throw new Error(`Invalid timeout: maximum is ${PROCESS_MAX_TIMEOUT_SECONDS} seconds`);
  }
  return timeoutMs;
}

/**
 * Pluggable operations for the bash tool.
 * Override these to delegate command execution to remote systems (for example SSH).
 */
export interface BashOperations {
  /**
   * Execute a command and stream output.
   * @param command The command to execute
   * @param cwd Working directory
   * @param options Execution options
   * @returns Promise resolving to exit code (null if killed)
   */
  exec: (
    command: string,
    cwd: string,
    options: {
      onData: (data: Buffer) => void;
      signal?: AbortSignal | undefined;
      timeout?: number | undefined;
      env?: NodeJS.ProcessEnv | undefined;
    },
  ) => Promise<{ exitCode: number | null }>;
}

/**
 * Create bash operations using SyPi's built-in local shell execution backend.
 *
 * This is useful for extensions that intercept user_bash and still want SyPi's
 * standard local shell behavior while wrapping or rewriting commands.
 */
export function createLocalBashOperations(options?: {
  shellPath?: string | undefined;
}): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      const timeoutMs = resolveTimeoutMs(timeout);
      if (signal?.aborted) {
        throw new Error("aborted");
      }
      const shellConfig = getShellConfig(options?.shellPath);
      if (shellConfig.notice !== undefined) onData(Buffer.from(`${shellConfig.notice}\n`, "utf-8"));
      try {
        await fsAccess(cwd, constants.F_OK);
      } catch {
        throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
      }

      const commandFromStdin = shellConfig.commandTransport === "stdin";
      const child = spawn(
        shellConfig.shell,
        commandFromStdin ? shellConfig.args : [...shellConfig.args, command],
        {
          cwd,
          detached: process.platform !== "win32",
          env: env ?? getShellEnv(),
          stdio: [commandFromStdin ? "pipe" : "ignore", "pipe", "pipe"],
          windowsHide: true,
        },
      );
      if (commandFromStdin) {
        child.stdin?.on("error", () => {});
        child.stdin?.end(command);
      }
      if (child.pid) trackDetachedChildPid(child.pid);
      let timedOut = false;
      let terminationFailed = false;
      let terminationPromise: Promise<void> | undefined;
      let timeoutHandle: NodeJS.Timeout | undefined;
      const requestTermination = () => {
        if (child.pid === undefined) return;
        terminationPromise ??= terminateProcessTree(child.pid).catch((error: unknown) => {
          terminationFailed = true;
          throw error;
        });
      };
      const onAbort = () => {
        requestTermination();
      };

      try {
        // Set timeout if provided.
        if (timeoutMs !== undefined) {
          timeoutHandle = setTimeout(() => {
            timedOut = true;
            requestTermination();
          }, timeoutMs);
        }
        // Stream stdout and stderr.
        child.stdout?.on("data", onData);
        child.stderr?.on("data", onData);
        // Handle abort signal by killing the entire process tree.
        if (signal) {
          if (signal.aborted) onAbort();
          else signal.addEventListener("abort", onAbort, { once: true });
        }
        // Handle shell spawn errors and wait for the process to terminate without hanging
        // on inherited stdio handles held by detached descendants.
        const exitCode = await waitForChildProcess(child);
        if (terminationPromise !== undefined) await terminationPromise;
        if (signal?.aborted) {
          throw new Error("aborted");
        }
        if (timedOut) {
          throw new Error(`timeout:${timeout}`);
        }
        return { exitCode };
      } finally {
        if (child.pid && !terminationFailed) untrackDetachedChildPid(child.pid);
        if (timeoutHandle) clearTimeout(timeoutHandle);
        if (signal) signal.removeEventListener("abort", onAbort);
      }
    },
  };
}
