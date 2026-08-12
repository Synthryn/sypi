import { spawn } from "node:child_process";
const LAZYGIT_COMMAND = "lazygit";
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
function liveSpawn(command, args, options) {
  return spawn(command, [...args], options);
}
/** Check PATH without starting the full-screen child process. */
export async function isLazygitInstalled(api, cwd) {
  try {
    const result = await api.exec(LAZYGIT_COMMAND, ["--version"], { cwd, timeout: 2000 });
    return result.code === 0;
  } catch {
    return false;
  }
}
/** Run lazygit with inherited terminal streams and no shell interpolation. */
export function runLazygit(cwd, options = {}) {
  const command = options.command ?? LAZYGIT_COMMAND;
  const args = options.args ?? [];
  const spawnProcess = options.spawn ?? liveSpawn;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    let child;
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
    child.once("error", (error) => {
      finish({ kind: "error", message: error.message });
    });
    child.once("close", (code, signal) => {
      finish({ kind: "exit", code, signal });
    });
  });
}
function restartTui(tui, stopped) {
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
export function openLazygit(ctx, options = {}) {
  return ctx.ui.custom(
    (tui, _theme, _keybindings, done) => {
      let child;
      let stopped = false;
      let restored = false;
      let finished = false;
      const restore = () => {
        if (restored) return undefined;
        restored = true;
        return restartTui(tui, stopped);
      };
      const finish = (result) => {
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
        }).then(finish, (error) => finish({ kind: "error", message: errorMessage(error) }));
      } catch (error) {
        finish({ kind: "error", message: errorMessage(error) });
      }
      const surface = {
        render: () => [],
        invalidate: () => undefined,
        dispose: () => {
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
function reportResult(ctx, result) {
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
export function registerLazygit(api, dependencies = {}) {
  const checkInstalled = dependencies.isInstalled ?? ((cwd) => isLazygitInstalled(api, cwd));
  const open = dependencies.open ?? openLazygit;
  api.registerCommand("git", {
    description: "Open lazygit for the current project",
    handler: async (args, ctx) => {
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
export default function lazygit(api) {
  registerLazygit(api);
}
