/**
 * Local shell execution backend for the `user_bash` operations.
 *
 * The product owns the real implementation (`createLocalBashOperations` in
 * `core/tools/bash.ts`) but does not export it through the extension-api
 * barrel yet, so this package carries a node-only stand-in with the same
 * `BashOperations` contract. Swap this module for the barrel export once it
 * lands; the exec wrapper in `index.ts` is the only consumer.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { access } from "node:fs/promises";
import { constants } from "node:fs";

/**
 * Pluggable operations for the bash tool. Override these to delegate command
 * execution to remote systems (for example SSH).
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

interface ShellConfig {
  shell: string;
  args: string[];
}

/** Resolve the shell: an explicit path, bash when available, else sh (cmd on Windows). */
function resolveShell(shellPath: string | undefined): ShellConfig {
  if (shellPath !== undefined) return { shell: shellPath, args: ["-c"] };
  if (process.platform === "win32") {
    return { shell: "cmd.exe", args: ["/d", "/s", "/c"] };
  }
  const candidates = ["/bin/bash", process.env["SHELL"], "/bin/sh"];
  for (const candidate of candidates) {
    if (candidate !== undefined && candidate !== "" && existsSync(candidate)) {
      return { shell: candidate, args: ["-c"] };
    }
  }
  return { shell: "/bin/sh", args: ["-c"] };
}

/**
 * Create bash operations using the local shell. `detached` puts the child in
 * its own process group so an abort or timeout can kill the whole tree.
 */
export function createLocalBashOperations(options?: {
  shellPath?: string | undefined;
}): BashOperations {
  return {
    exec: async (command, cwd, { onData, signal, timeout, env }) => {
      try {
        await access(cwd, constants.F_OK);
      } catch {
        throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`);
      }
      const shellConfig = resolveShell(options?.shellPath);
      const child = spawn(shellConfig.shell, [...shellConfig.args, command], {
        cwd,
        detached: process.platform !== "win32",
        env: env ?? process.env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });

      let timedOut = false;
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      const killTree = (): void => {
        if (child.pid === undefined) return;
        if (process.platform === "win32") {
          child.kill();
        } else {
          try {
            process.kill(-child.pid, "SIGKILL");
          } catch {
            child.kill("SIGKILL");
          }
        }
      };
      const onAbort = (): void => killTree();
      if (timeout !== undefined && timeout > 0) {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          killTree();
        }, timeout * 1000);
      }
      if (signal !== undefined) {
        if (signal.aborted) killTree();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
      child.stdout?.on("data", onData);
      child.stderr?.on("data", onData);
      try {
        const exitCode = await new Promise<number | null>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code));
        });
        if (signal?.aborted) throw new Error("aborted");
        if (timedOut) throw new Error(`timeout:${timeout}`);
        return { exitCode };
      } finally {
        if (timeoutHandle !== undefined) clearTimeout(timeoutHandle);
        if (signal !== undefined) signal.removeEventListener("abort", onAbort);
      }
    },
  };
}
