import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import type { Component, TUI } from "@synthryn/sypi-tui";
import type {
  ExtensionAPI,
  ExtensionCommandContext,
} from "@synthryn/sypi-coding-agent/extension-api";

const LAZYGIT_COMMAND = "lazygit";

export type LazyGitResult =
  | {
      readonly kind: "exit";
      readonly code: number | null;
      readonly signal: NodeJS.Signals | null;
    }
  | { readonly kind: "error"; readonly message: string };

export interface LazyGitLaunchOptions {
  readonly args?: readonly string[];
  readonly command?: string;
  readonly onChild?: (child: ChildProcess) => void;
  readonly spawn?: (
    command: string,
    args: readonly string[],
    options: SpawnOptions,
  ) => ChildProcess;
}

export interface LazyGitCommandDependencies {
  readonly isInstalled?: (cwd: string) => Promise<boolean>;
  readonly open?: (ctx: ExtensionCommandContext) => Promise<LazyGitResult | undefined>;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function liveSpawn(command: string, args: readonly string[], options: SpawnOptions): ChildProcess {
  return spawn(command, [...args], options);
}

/** Check PATH without starting the full-screen child process. */
export async function isLazygitInstalled(api: ExtensionAPI, cwd: string): Promise<boolean> {
  try {
    const result = await api.exec(LAZYGIT_COMMAND, ["--version"], { cwd, timeout: 2000 });
    return result.code === 0;
  } catch {
    return false;
  }
}

/** Run lazygit with inherited terminal streams and no shell interpolation. */
export function runLazygit(
  cwd: string,
  options: LazyGitLaunchOptions = {},
): Promise<LazyGitResult> {
  const command = options.command ?? LAZYGIT_COMMAND;
  const args = options.args ?? [];
  const spawnProcess = options.spawn ?? liveSpawn;

  return new Promise((resolve) => {
    let settled = false;
    const finish = (result: LazyGitResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    let child: ChildProcess;
    try {
      child = spawnProcess(command, args, {
        cwd,
        shell: false,
        stdio: "inherit",
      });
    } catch (error) {
      finish({ kind: "error", message: errorMessage(error) });
      return;
    }

    options.onChild?.(child);
    child.once("error", (error: Error) => {
      finish({ kind: "error", message: error.message });
    });
    child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
      finish({ kind: "exit", code, signal });
    });
  });
}

function restartTui(tui: TUI, stopped: boolean): LazyGitResult | undefined {
  if (!stopped) return undefined;
  try {
    tui.start();
    tui.requestRender(true);
    return undefined;
  } catch (error) {
    return { kind: "error", message: `could not resume sypi: ${errorMessage(error)}` };
  }
}

/** Temporarily give terminal ownership to lazygit, then restore SyPi. */
export function openLazygit(
  ctx: ExtensionCommandContext,
  options: LazyGitLaunchOptions = {},
): Promise<LazyGitResult | undefined> {
  return ctx.ui.custom<LazyGitResult | undefined>(
    (tui, _theme, _keybindings, done) => {
      let child: ChildProcess | undefined;
      let stopped = false;
      let restored = false;
      let finished = false;

      const restore = (): LazyGitResult | undefined => {
        if (restored) return undefined;
        restored = true;
        return restartTui(tui, stopped);
      };

      const finish = (result: LazyGitResult): void => {
        if (finished) return;
        finished = true;
        done(restore() ?? result);
      };

      try {
        tui.stop();
        stopped = true;
        void runLazygit(ctx.cwd, {
          ...options,
          onChild: (spawned) => {
            child = spawned;
            options.onChild?.(spawned);
          },
        }).then(finish, (error: unknown) =>
          finish({ kind: "error", message: errorMessage(error) }),
        );
      } catch (error) {
        finish({ kind: "error", message: errorMessage(error) });
      }

      const surface: Component = {
        render: (): string[] => [],
        invalidate: (): void => undefined,
        dispose: (): void => {
          if (finished) return;
          finished = true;
          child?.kill(process.platform === "win32" ? undefined : "SIGTERM");
          restore();
        },
      };
      return surface;
    },
    { overlay: false },
  );
}

function reportResult(ctx: ExtensionCommandContext, result: LazyGitResult | undefined): void {
  if (result === undefined || (result.kind === "exit" && result.code === 0)) return;
  if (result.kind === "error") {
    ctx.ui.notify(`git: could not launch lazygit — ${result.message}`, "error");
    return;
  }
  const status =
    result.signal !== null
      ? `signal ${result.signal}`
      : result.code === null
        ? "without an exit code"
        : `exit code ${result.code}`;
  ctx.ui.notify(`git: lazygit exited with ${status}`, "warning");
}

export function registerLazygit(
  api: ExtensionAPI,
  dependencies: LazyGitCommandDependencies = {},
): void {
  const checkInstalled =
    dependencies.isInstalled ?? ((cwd: string) => isLazygitInstalled(api, cwd));
  const open = dependencies.open ?? openLazygit;

  api.registerCommand("git", {
    description: "Open lazygit for the current project",
    handler: async (args, ctx): Promise<void> => {
      if (args.trim() !== "") {
        ctx.ui.notify("git: usage /git", "warning");
        return;
      }
      if (ctx.mode !== "tui" || !ctx.hasUI) {
        ctx.ui.notify("git: /git requires an interactive terminal", "warning");
        return;
      }
      if (!(await checkInstalled(ctx.cwd))) {
        ctx.ui.notify(
          "git: lazygit is not installed or not on PATH — install lazygit, then run /git again",
          "warning",
        );
        return;
      }
      try {
        reportResult(ctx, await open(ctx));
      } catch (error) {
        ctx.ui.notify(`git: ${errorMessage(error)}`, "error");
      }
    },
  });
}

export default function lazygit(api: ExtensionAPI): void {
  registerLazygit(api);
}
