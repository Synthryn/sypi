import { fork, type ChildProcess } from "node:child_process";
import { getCompileCacheDir } from "node:module";
import { existsSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runtimeWorkspace } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import {
  acquirePrivateFileLock,
  PrivateFileBusyError,
  type PrivateFileLease,
} from "../../../../packages/runtime/src/storage/private-files.ts";

export interface RuntimeEndpoint {
  readonly socketPath: string;
  readonly userCredentialPath: string;
}

// How long a lease nobody is starting a runtime under may stay busy. A runtime that is starting is
// waited for as long as it lives: its own start takes under a second on an idle machine and grows
// with the machine's load, so no fixed bound tells "slow" from "stuck" fairly.
const LAUNCH_WAIT_MS = 12_000;

/** The built runtime entry: the nearest `dist/packages/runtime/src/main.js` above this file. */
export function findRuntimeEntry(from: string = dirname(fileURLToPath(import.meta.url))): URL {
  for (let dir = from; ; dir = dirname(dir)) {
    const entry = join(dir, "dist", "packages", "runtime", "src", "main.js");
    if (existsSync(entry)) return pathToFileURL(entry);
    if (dirname(dir) === dir) {
      throw new Error("the runtime is not built; run `pnpm run build` first");
    }
  }
}

function startingRecord(stateDirectory: string): string {
  return resolve(stateDirectory, "runtime-starting.pid");
}

function listening(socketPath: string): Promise<boolean> {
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

/** True while the runtime for this state directory, or a launcher's unfinished fork, is alive. */
export function runtimeAlive(stateDirectory: string): boolean {
  return [`${resolve(stateDirectory, "runtime.sock")}.lock`, startingRecord(stateDirectory)].some(
    (path) => {
      try {
        const owner: unknown = JSON.parse(readFileSync(path, "utf8"));
        const pid = owner !== null && typeof owner === "object" && "pid" in owner ? owner.pid : 0;
        if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return false;
        process.kill(pid, 0);
        return true;
      } catch (error) {
        return error instanceof Error && "code" in error && error.code === "EPERM";
      }
    },
  );
}

/** Resolves once the runtime serving this state directory has exited; rejects after `timeoutMs`. */
export async function waitForRuntimeExit(
  stateDirectory: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (runtimeAlive(stateDirectory)) {
    if (Date.now() >= deadline) {
      throw new Error(`the SyPi runtime in ${stateDirectory} did not exit in ${timeoutMs} ms`);
    }
    await delay(50);
  }
}

function forkRuntime(entry: URL, args: readonly string[], stateDirectory: string): ChildProcess {
  const cache = getCompileCacheDir();
  const child = fork(entry, [...args], {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    // No heap-shrinking collections while idle; a capped young generation keeps the start-up burst
    // from leaving 32 MB of new space committed (measured ~30 MB off the idle runtime).
    execArgv: ["--no-memory-reducer", "--max-semi-space-size=1"],
    // The runtime loads the same kind of module graph: the client's compile cache saves it a quarter of its start.
    env: { ...process.env, ...(cache === undefined ? {} : { NODE_COMPILE_CACHE: cache }) },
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

async function awaitReady(child: ChildProcess, stateDirectory: string): Promise<void> {
  try {
    await new Promise<void>((accept, reject) => {
      child.once("error", reject);
      child.once("close", (code) => {
        reject(new Error(`Runtime startup failed: exit ${code ?? "signal"}`));
      });
      child.once("message", (message) => {
        const kind: unknown =
          message !== null && typeof message === "object" && Reflect.get(message, "kind");
        const failure: unknown =
          kind === "runtime-failed" && Reflect.get(message as object, "message");
        if (typeof failure === "string") {
          child.kill("SIGTERM");
          reject(new Error(`Runtime startup failed: ${failure.slice(0, 500)}`));
        } else if (kind === "runtime-ready") accept();
        else reject(new Error("Invalid runtime startup receipt"));
      });
    });
  } finally {
    child.unref();
    rmSync(startingRecord(stateDirectory), { force: true });
  }
}

/**
 * Attach to the runtime serving this state directory, or start one. The runtime owns its own
 * session, so closing the terminal cannot kill admitted work. One launcher at a time starts a
 * runtime per state directory; concurrent launchers wait and attach.
 */
export async function attachOrStartRuntime(
  stateDirectory: string,
  workspaceDirectory: string,
  runtimeArgs: readonly string[],
  entry: URL = findRuntimeEntry(),
): Promise<RuntimeEndpoint> {
  const socketPath = resolve(stateDirectory, "runtime.sock");
  const endpoint = {
    socketPath,
    userCredentialPath: resolve(stateDirectory, "runtime-user.token"),
  };
  // A runtime this launcher saw starting belongs to a launcher about to attach to it; only one that
  // was already serving on the first look is a leftover that may be asked to leave.
  let waited = false;
  const attachLive = async (): Promise<RuntimeEndpoint | undefined> => {
    const socket = await lstat(socketPath).catch((error: unknown) => {
      if (
        error !== null &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT"
      ) {
        return undefined;
      }
      throw error;
    });
    if (!socket || !(await listening(socketPath))) return undefined;
    const served = runtimeWorkspace(stateDirectory);
    if (served === undefined) {
      throw new Error(
        `A SyPi runtime that does not report its workspace is using ${stateDirectory}; quit it or choose another --state-directory`,
      );
    }
    const wanted = realpathSync(workspaceDirectory);
    if (served !== wanted) {
      if (waited) {
        throw new Error(
          `The SyPi runtime using ${stateDirectory} was just started for ${served}; choose another --state-directory to work in ${wanted} at the same time`,
        );
      }
      const busy = await retireIdle(endpoint);
      if (busy !== undefined) {
        throw new Error(
          `The SyPi runtime using ${stateDirectory} serves ${served} and cannot switch to ${wanted} because ${busy}; wait for it, or choose another --state-directory`,
        );
      }
      await waitForRuntimeExit(stateDirectory);
      return undefined;
    }
    return endpoint;
  };
  let deadline = Date.now() + LAUNCH_WAIT_MS;
  let lease: PrivateFileLease | undefined;
  for (;;) {
    const live = await attachLive();
    if (live) return live;
    if (!runtimeAlive(stateDirectory)) {
      try {
        lease = acquirePrivateFileLock(resolve(stateDirectory, "runtime-launch"));
        break;
      } catch (error) {
        if (!(error instanceof PrivateFileBusyError)) break;
      }
    } else deadline = Date.now() + LAUNCH_WAIT_MS; // a live starting runtime is waited for
    waited = true;
    if (Date.now() >= deadline) {
      throw new Error(
        `Another SyPi launcher or runtime did not finish starting in ${stateDirectory}; quit it or choose another --state-directory`,
      );
    }
    await delay(50);
  }
  try {
    waited ||= lease !== undefined; // a runtime that came up before the lease was ours is fresh
    const live = lease ? await attachLive() : undefined;
    if (live) return live;
    await awaitReady(forkRuntime(entry, runtimeArgs, stateDirectory), stateDirectory);
  } finally {
    lease?.release();
  }
  return endpoint;
}

/**
 * Asks an idle runtime to exit so another can serve a different workspace; otherwise the reason it
 * refused (a run is active or queued, or another client is attached).
 */
export async function retireIdle(endpoint: RuntimeEndpoint): Promise<string | undefined> {
  // Not static imports: only a launch that meets another workspace's runtime needs a connection.
  const [{ connectPrivateLocalService }, { createExitPeer }] = await Promise.all([
    import("../../../../packages/client/src/local-connection.ts"),
    import("../../../../packages/client/src/exit-peer.ts"),
  ]);
  const connection = await connectPrivateLocalService({
    socketPath: endpoint.socketPath,
    credentialPath: endpoint.userCredentialPath,
  });
  try {
    const retired = await createExitPeer(connection).retire();
    return retired.status === "busy" ? retired.reason : undefined;
  } finally {
    await connection.close();
  }
}

interface EarlyLaunch {
  readonly key: string;
  readonly endpoint: Promise<RuntimeEndpoint>;
  readonly child: ChildProcess;
  readonly stateDirectory: string;
  readonly lease: PrivateFileLease;
}
let earlyLaunch: EarlyLaunch | undefined;

const launchKey = (stateDirectory: string, workspaceDirectory: string, args: readonly string[]) =>
  JSON.stringify([stateDirectory, workspaceDirectory, args]);

/**
 * Starts the runtime for a plain cold start before the client finishes its own setup, so the two
 * overlap. Only the cold path qualifies: any existing socket (live or stale) or a busy lease is
 * left to `attachOrStartRuntime`. The caller validates the command line first; a client that
 * rejects afterwards calls `cancelEarlyLaunch`, otherwise it claims the result with
 * `takeEarlyLaunch`. Everything up to the fork is synchronous so no I/O callback interleaves.
 */
export function beginEarlyLaunch(
  stateDirectory: string,
  workspaceDirectory: string,
  runtimeArgs: readonly string[],
  entry: URL = findRuntimeEntry(),
): void {
  const socketPath = resolve(stateDirectory, "runtime.sock");
  let lease: PrivateFileLease;
  try {
    if (existsSync(socketPath) || runtimeAlive(stateDirectory)) return;
    lease = acquirePrivateFileLock(resolve(stateDirectory, "runtime-launch"));
  } catch {
    // Busy lease or unusable state directory: attachOrStartRuntime waits or reports it.
    return;
  }
  // A launcher that held the lease before us may have finished meanwhile.
  if (existsSync(socketPath)) {
    lease.release();
    return;
  }
  let child: ChildProcess;
  try {
    child = forkRuntime(entry, runtimeArgs, stateDirectory);
  } catch (error) {
    lease.release();
    throw error;
  }
  const ready = awaitReady(child, stateDirectory)
    .then(() => ({ socketPath, userCredentialPath: resolve(stateDirectory, "runtime-user.token") }))
    .finally(() => lease.release());
  // A failure is reported where the client claims the launch, not as an unhandled rejection.
  ready.catch(() => {});
  earlyLaunch = {
    key: launchKey(stateDirectory, workspaceDirectory, runtimeArgs),
    endpoint: ready,
    child,
    stateDirectory,
    lease,
  };
}

/** Stops an early launch nobody claimed, so a rejected client leaves no runtime and no lease behind. */
export function cancelEarlyLaunch(): void {
  const unclaimed = earlyLaunch;
  earlyLaunch = undefined;
  if (!unclaimed) return;
  unclaimed.child.kill("SIGTERM");
  rmSync(startingRecord(unclaimed.stateDirectory), { force: true });
  try {
    unclaimed.lease.release();
  } catch {
    // The lock file is already gone; a dead owner is reclaimed on the next launch.
  }
}

/** The early launch for exactly these parameters, claimed once; otherwise undefined. */
export function takeEarlyLaunch(
  stateDirectory: string,
  workspaceDirectory: string,
  runtimeArgs: readonly string[],
): Promise<RuntimeEndpoint> | undefined {
  if (earlyLaunch?.key !== launchKey(stateDirectory, workspaceDirectory, runtimeArgs)) {
    return undefined;
  }
  const { endpoint } = earlyLaunch;
  earlyLaunch = undefined;
  return endpoint;
}
