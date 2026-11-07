import { fork, type ChildProcess } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { runtimeWorkspace } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import {
  acquirePrivateFileLock,
  PrivateFileBusyError,
  type PrivateFileLease,
} from "../../../../packages/runtime/src/storage/private-files.ts";

const UI_FLAGS = [
  "--ui",
  "--submit-key",
  "--stop-continue-key",
  "--search-key",
  "--composer-max-rows",
];

const DEFAULT_RUNTIME_ENTRY = new URL("../../../../packages/runtime/src/main.js", import.meta.url);
type RuntimeEndpoint = { readonly socketPath: string; readonly userCredentialPath: string };
let earlyLaunch: { readonly key: string; readonly endpoint: Promise<RuntimeEndpoint> } | undefined;

function launchKey(stateDirectory: string, workspaceDirectory: string, args: readonly string[]) {
  return JSON.stringify([stateDirectory, workspaceDirectory, args]);
}

/**
 * Starts the runtime for a private-state launch before the client's modules finish loading, so
 * the two overlap. Only the location is read here; the client still validates every argument
 * and claims the result with `takeEarlyLaunch`, and the runtime validates its own arguments.
 */
export function beginEarlyLaunch(
  args: readonly string[],
  runtimeEntry = DEFAULT_RUNTIME_ENTRY,
): void {
  let stateDirectory: string | undefined;
  let workspaceDirectory = process.cwd();
  for (let index = 0; index < args.length; index++) {
    const value = args[index + 1];
    switch (args[index]) {
      case "--socket-path":
      case "--user-credential":
        return;
      case "--state-directory":
        if (value) stateDirectory = resolve(value);
        break;
      case "--workspace":
        if (value) workspaceDirectory = resolve(value);
        break;
    }
  }
  if (!stateDirectory) return;
  // Module loading keeps the event loop from running I/O callbacks, so everything up to the
  // fork is synchronous. Only the plain cold start qualifies: any existing socket (live or
  // stale) goes through the full liveness check in attachOrStartRuntime instead.
  const socketPath = resolve(stateDirectory, "runtime.sock");
  let lease: PrivateFileLease | undefined;
  try {
    if (existsSync(socketPath)) return;
    lease = acquirePrivateFileLock(resolve(stateDirectory, "runtime-launch"));
    // A launcher that held the lease before us may have finished meanwhile.
    if (existsSync(socketPath)) {
      lease.release();
      return;
    }
  } catch {
    // Busy lease or unusable state directory: attachOrStartRuntime waits or reports it.
    return;
  }
  const held = lease;
  const ready = awaitRuntimeReady(forkRuntime(args, runtimeEntry))
    .then(() => ({
      socketPath,
      userCredentialPath: resolve(stateDirectory, "runtime-user.token"),
    }))
    .finally(() => held.release());
  // A failure is reported where the client claims the launch, not as an unhandled rejection.
  ready.catch(() => {});
  earlyLaunch = { key: launchKey(stateDirectory, workspaceDirectory, args), endpoint: ready };
}

/** The early launch for exactly these parameters, if one was started. */
export function takeEarlyLaunch(
  stateDirectory: string,
  workspaceDirectory: string,
  args: readonly string[],
): Promise<RuntimeEndpoint> | undefined {
  if (earlyLaunch?.key !== launchKey(stateDirectory, workspaceDirectory, args)) return undefined;
  const { endpoint } = earlyLaunch;
  earlyLaunch = undefined;
  return endpoint;
}

/** The CLI's runtime owns a separate session, so closing a terminal cannot kill admitted work. */
export async function attachOrStartRuntime(
  stateDirectory: string,
  workspaceDirectory: string,
  args: readonly string[],
  runtimeEntry = DEFAULT_RUNTIME_ENTRY,
) {
  const socketPath = resolve(stateDirectory, "runtime.sock");
  const userCredentialPath = resolve(stateDirectory, "runtime-user.token");
  const endpoint = { socketPath, userCredentialPath };
  const attachLive = async (): Promise<typeof endpoint | undefined> => {
    const socket = await lstat(socketPath).catch((error: unknown) => {
      if (error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT")
        return undefined;
      throw error;
    });
    if (!socket || !(await runtimeListening(socketPath))) return undefined;
    const served = runtimeWorkspace(stateDirectory);
    if (served === undefined)
      throw new Error(
        `A SyPi runtime that does not report its workspace is using ${stateDirectory}; quit it or choose another --state-directory`,
      );
    if (served !== realpathSync(workspaceDirectory))
      throw new Error(
        `The SyPi runtime using ${stateDirectory} serves ${served}; quit that session or choose another --state-directory`,
      );
    return endpoint;
  };
  // Only one launcher at a time starts a runtime for this home; concurrent launchers wait
  // for it and attach, so they share one service identity. The runtime's own endpoint lease
  // still refuses a second owner started any other way.
  const deadline = Date.now() + LAUNCH_WAIT_MS;
  let lease: PrivateFileLease | undefined;
  for (;;) {
    const live = await attachLive();
    if (live) return live;
    try {
      lease = acquirePrivateFileLock(resolve(stateDirectory, "runtime-launch"));
      break;
    } catch (error) {
      // Any other state problem is reported by the runtime start below.
      if (!(error instanceof PrivateFileBusyError)) break;
    }
    if (Date.now() >= deadline)
      throw new Error(
        `Another SyPi launcher did not finish starting the runtime in ${stateDirectory}`,
      );
    await delay(50);
  }
  try {
    // A launcher that held the lease before us may have finished while we waited.
    const live = lease ? await attachLive() : undefined;
    if (live) return live;
    await startRuntime(args, runtimeEntry);
  } finally {
    lease?.release();
  }
  return endpoint;
}

// Longer than the 10 s runtime startup bound of the launcher holding the lease.
const LAUNCH_WAIT_MS = 12_000;

function forkRuntime(args: readonly string[], runtimeEntry: URL): ChildProcess {
  const runtimeArgs = args.filter((_arg, index) => {
    return !UI_FLAGS.includes(args[index] ?? "") && !UI_FLAGS.includes(args[index - 1] ?? "");
  });
  return fork(runtimeEntry, runtimeArgs, {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    execArgv: [],
  });
}

async function startRuntime(args: readonly string[], runtimeEntry: URL): Promise<void> {
  await awaitRuntimeReady(forkRuntime(args, runtimeEntry));
}

async function awaitRuntimeReady(child: ChildProcess): Promise<void> {
  try {
    await new Promise<void>((accept, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGTERM");
        reject(new Error("Runtime startup timed out"));
      }, 10_000);
      child.once("error", (error) => {
        clearTimeout(timer);
        reject(error);
      });
      // close also waits for the IPC channel, so a sent failure receipt is handled first.
      child.once("close", (code) => {
        clearTimeout(timer);
        reject(new Error(`Runtime startup failed: exit ${code ?? "signal"}`));
      });
      child.once("message", (message) => {
        const record = message !== null && typeof message === "object" ? message : undefined;
        const kind: unknown = record && Reflect.get(record, "kind");
        const failure: unknown =
          record && kind === "runtime-failed" && Reflect.get(record, "message");
        if (typeof failure === "string") {
          clearTimeout(timer);
          // A failed runtime can keep helpers alive after reporting; it serves nobody.
          child.kill("SIGTERM");
          reject(new Error(`Runtime startup failed: ${failure.slice(0, 500)}`));
          return;
        }
        clearTimeout(timer);
        if (kind === "runtime-ready") accept();
        else reject(new Error("Invalid runtime startup receipt"));
      });
    });
  } finally {
    child.unref();
  }
}

// A crashed runtime leaves its socket behind; a replacement runtime reclaims it.
function runtimeListening(socketPath: string): Promise<boolean> {
  return new Promise((accept, reject) => {
    const probe = createConnection(socketPath);
    probe.once("connect", () => {
      probe.destroy();
      accept(true);
    });
    probe.once("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ECONNREFUSED" || error.code === "ENOENT") accept(false);
      else reject(error);
    });
  });
}
