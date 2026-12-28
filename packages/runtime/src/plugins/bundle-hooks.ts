import { commandShell, windowsEnvironment } from "../commands/command-platform.ts";
import { runOwnedCommand } from "../commands/process-runner.ts";
import {
  sandboxed,
  sandboxedEnvironment,
  sandboxRefusal,
  type SandboxMode,
} from "../commands/sandbox.ts";
import { SandboxRefused } from "../commands/sandbox-git.ts";
import type { BundleHook, BundleHookEvent } from "./bundle-dirs.ts";

export interface BundleHookRun {
  readonly command: string;
  readonly ok: boolean;
  /** What went wrong, or the first line the hook printed to stderr when it failed. */
  readonly detail: string;
}

/**
 * Runs the hooks of one event, one after another, each as `sh -c <command>` in the workspace with a
 * small environment (not the app's own: no tokens or credentials pass through), the event as JSON on
 * stdin, a time limit and the command sandbox the person chose. Callers pass only hooks of a bundle the
 * person has agreed to; a failing hook is reported and never stops the others or the session.
 */
export async function runBundleHooks(
  hooks: readonly BundleHook[],
  event: BundleHookEvent,
  payload: Readonly<Record<string, unknown>>,
  where: {
    readonly workspace: string;
    readonly sandbox: SandboxMode;
    readonly signal?: AbortSignal;
  },
): Promise<BundleHookRun[]> {
  const input = JSON.stringify({ event, cwd: where.workspace, ...payload });
  const results: BundleHookRun[] = [];
  const shell = commandShell();
  for (const hook of hooks.filter((h) => h.event === event)) {
    // The runner takes only canonical paths; merged-usr Linux links /bin to usr/bin.
    if ("why" in shell) {
      results.push({ command: hook.command, ok: false, detail: shell.why });
      continue;
    }
    const plain = {
      executable: shell.path,
      argv: ["-c", hook.command],
      cwd: where.workspace,
    };
    const refusal = where.sandbox === "off" ? undefined : sandboxRefusal(where.sandbox);
    if (refusal !== undefined) {
      results.push({ command: hook.command, ok: false, detail: refusal });
      continue;
    }
    let wrapped;
    try {
      wrapped = sandboxed(plain, where.workspace, where.sandbox);
    } catch (error) {
      if (!(error instanceof SandboxRefused)) throw error;
      results.push({ command: hook.command, ok: false, detail: error.message });
      continue;
    }
    const { executable, argv } = wrapped;
    const result = await runOwnedCommand({
      executable,
      argv,
      cwd: where.workspace,
      env: sandboxedEnvironment(
        {
          ...windowsEnvironment(),
          PATH: process.env["PATH"] ?? "/usr/bin:/bin",
          HOME: process.env["HOME"] ?? process.env["USERPROFILE"] ?? "",
          LANG: process.env["LANG"] ?? "C.UTF-8",
        },
        where.sandbox,
      ),
      ...(where.signal === undefined ? {} : { signal: where.signal }),
      deadlineMs: hook.timeoutSeconds * 1000,
      maxStdoutBytes: 64 * 1024,
      maxStderrBytes: 8 * 1024,
      onStdin: (write, end) => {
        write(input);
        end();
      },
    });
    const ok = result.status === "exited" && result.exitCode === 0;
    results.push({
      command: hook.command,
      ok,
      detail: ok
        ? ""
        : result.stderr.toString("utf8").split("\n")[0]?.trim() ||
          result.error ||
          result.status + (result.exitCode === null ? "" : ` (exit ${result.exitCode})`),
    });
  }
  return results;
}
