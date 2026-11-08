import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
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
import { parseArguments } from "./arguments.ts";

const UI_FLAGS = [
  "--ui",
  "--submit-key",
  "--stop-continue-key",
  "--search-key",
  "--composer-max-rows",
];

const DEFAULT_RUNTIME_ENTRY = new URL("../../../../packages/runtime/src/main.js", import.meta.url);
type RuntimeEndpoint = {
  readonly socketPath: string;
  readonly userCredentialPath: string;
};
interface EarlyLaunch {
  readonly key: string;
  readonly endpoint: Promise<RuntimeEndpoint>;
  readonly child: ChildProcess;
  readonly lease: PrivateFileLease;
}
let earlyLaunch: EarlyLaunch | undefined;

function launchKey(stateDirectory: string, workspaceDirectory: string, args: readonly string[]) {
  return JSON.stringify([stateDirectory, workspaceDirectory, args]);
}

/**
 * Starts the runtime for a private-state launch before the client's modules finish loading, so
 * the two overlap. The arguments go through the client's own parser first, so nothing starts for
 * a command line the client would reject. Only the shortcut-conflict check is left to the client:
 * it needs the native keymap, whose load would cost more than the overlap saves; the client then
 * cancels the launch. Otherwise the client claims the result with `takeEarlyLaunch`.
 */
export function beginEarlyLaunch(
  args: readonly string[],
  runtimeEntry = DEFAULT_RUNTIME_ENTRY,
): void {
  if (args[0] === "import-history") return;
  let stateDirectory: string;
  let workspaceDirectory: string;
  try {
    const { runtime } = parseArguments(args, () => {});
    if ("socketPath" in runtime) return;
    ({ stateDirectory, workspaceDirectory } = runtime);
  } catch {
    // The client reports the rejection.
    return;
  }
  // Module loading keeps the event loop from running I/O callbacks, so everything up to the
  // fork is synchronous. Only the plain cold start qualifies: any existing socket (live or
  // stale) goes through the full liveness check in attachOrStartRuntime instead.
  const socketPath = resolve(stateDirectory, "runtime.sock");
  let lease: PrivateFileLease | undefined;
  try {
    if (existsSync(socketPath) || runtimeAlive(stateDirectory)) return;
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
  let child: ChildProcess;
  try {
    child = forkRuntime(args, runtimeEntry, stateDirectory);
  } catch (error) {
    held.release();
    throw error;
  }
  const ready = awaitRuntimeReady(child, stateDirectory)
    .then(() => ({
      socketPath,
      userCredentialPath: resolve(stateDirectory, "runtime-user.token"),
    }))
    .finally(() => held.release());
  // A failure is reported where the client claims the launch, not as an unhandled rejection.
  ready.catch(() => {});
  earlyLaunch = {
    key: launchKey(stateDirectory, workspaceDirectory, args),
    endpoint: ready,
    child,
    lease: held,
  };
}

/** Stops an early launch nobody claimed, so a rejected command line leaves no runtime behind. */
export function cancelEarlyLaunch(): void {
  const unclaimed = earlyLaunch;
  earlyLaunch = undefined;
  if (!unclaimed) return;
  unclaimed.child.kill("SIGTERM");
  try {
    unclaimed.lease.release();
  } catch {
    // The lock file is already gone or unreadable; the dead owner is reclaimed on next launch.
  }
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
    // A live owner without a listening socket is a runtime still starting or stopping (for
    // example one whose launcher was killed); starting a second one would only fail on its lease.
    if (!runtimeAlive(stateDirectory)) {
      try {
        lease = acquirePrivateFileLock(resolve(stateDirectory, "runtime-launch"));
        break;
      } catch (error) {
        // Any other state problem is reported by the runtime start below.
        if (!(error instanceof PrivateFileBusyError)) break;
      }
    }
    if (Date.now() >= deadline)
      throw new Error(
        `Another SyPi launcher or runtime did not finish starting in ${stateDirectory}; quit it or choose another --state-directory`,
      );
    await delay(50);
  }
  try {
    // A launcher that held the lease before us may have finished while we waited.
    const live = lease ? await attachLive() : undefined;
    if (live) return live;
    await startRuntime(args, runtimeEntry, stateDirectory);
  } finally {
    lease?.release();
  }
  return endpoint;
}

/**
 * True while a runtime for this state directory is alive: the process recorded in the endpoint
 * lease (it owns the credentials) or the one a launcher forked and has not yet seen ready. A
 * killed launcher leaves the latter behind, and the runtime outlives it.
 */
function runtimeAlive(stateDirectory: string): boolean {
  return [`${resolve(stateDirectory, "runtime.sock")}.lock`, startingRecord(stateDirectory)].some(
    (path) => {
      try {
        const owner: unknown = JSON.parse(readFileSync(path, "utf8"));
        const pid = owner !== null && typeof owner === "object" && "pid" in owner ? owner.pid : 0;
        if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // PID reuse is treated as alive, like the lease's own reclaim check.
        return error instanceof Error && "code" in error && error.code === "EPERM";
      }
    },
  );
}

function startingRecord(stateDirectory: string): string {
  return resolve(stateDirectory, "runtime-starting.pid");
}

// Longer than the 10 s runtime startup bound of the launcher holding the lease.
const LAUNCH_WAIT_MS = 12_000;

function forkRuntime(
  args: readonly string[],
  runtimeEntry: URL,
  stateDirectory: string,
): ChildProcess {
  const runtimeArgs = args.filter((_arg, index) => {
    return !UI_FLAGS.includes(args[index] ?? "") && !UI_FLAGS.includes(args[index - 1] ?? "");
  });
  const child = fork(runtimeEntry, runtimeArgs, {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    execArgv: [],
  });
  try {
    writeFileSync(startingRecord(stateDirectory), JSON.stringify({ pid: child.pid }), {
      mode: 0o600,
    });
  } catch {
    // An unusable state directory is reported by the runtime's own startup failure.
  }
  return child;
}

async function startRuntime(
  args: readonly string[],
  runtimeEntry: URL,
  stateDirectory: string,
): Promise<void> {
  await awaitRuntimeReady(forkRuntime(args, runtimeEntry, stateDirectory), stateDirectory);
}

async function awaitRuntimeReady(child: ChildProcess, stateDirectory: string): Promise<void> {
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
    rmSync(startingRecord(stateDirectory), { force: true });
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
