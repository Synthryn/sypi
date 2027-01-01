import { compileCacheEnvironment } from "../config/node-runtime.ts";
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { lstat } from "node:fs/promises";
import { createConnection } from "node:net";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  endpointAddress,
  usesNamedPipes,
} from "../../../../packages/protocol/src/private-endpoint.ts";
import { legacyRuntimeWorkspace } from "../../../../packages/runtime/src/service/runtime-workspace.ts";
import {
  acquirePrivateFileLock,
  lockOwnerState,
  PrivateFileBusyError,
  type PrivateFileLease,
} from "../../../../packages/runtime/src/storage/private-files.ts";
import { withholdCredentials } from "../../../../packages/runtime/src/service/credential-handover.ts";
import { realPath } from "../../../../packages/protocol/src/real-path.ts";

export interface RuntimeEndpoint {
  readonly socketPath: string;
  readonly userCredentialPath: string;
}

// How long a lease nobody is starting a runtime under may stay busy. A runtime that is starting is
// waited for much longer: its own start takes under a second on an idle machine and grows
// with the machine's load.
const LAUNCH_WAIT_MS = 12_000;
/** How long a live process may hold the runtime without opening its socket. */
const SILENT_OWNER_MS = 120_000;
/** The same, when its start time cannot show that it is the process that took the lock. */
const UNKNOWN_OWNER_MS = 12_000;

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

async function listening(socketPath: string): Promise<boolean> {
  const address = await endpointAddress(socketPath);
  if (address === undefined) return false;
  return new Promise((accept, reject) => {
    const probe = createConnection(address);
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

/** The live process holding this state directory's runtime, or a launcher's unfinished fork. */
export function runtimeOwner(
  stateDirectory: string,
): { readonly pid: number; readonly verified: boolean; readonly record: string } | undefined {
  for (const record of [
    `${resolve(stateDirectory, "runtime.sock")}.lock`,
    startingRecord(stateDirectory),
  ]) {
    let owner: unknown;
    try {
      owner = JSON.parse(readFileSync(record, "utf8"));
    } catch {
      continue;
    }
    if (owner === null || typeof owner !== "object" || !("pid" in owner)) continue;
    const { pid } = owner;
    if (typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) continue;
    const state = lockOwnerState(
      pid,
      "startedAt" in owner ? owner.startedAt : undefined,
      "start" in owner ? owner.start : undefined,
    );
    if (state !== "dead") return { pid, verified: state === "same", record };
  }
  return undefined;
}

/** True while the runtime for this state directory, or a launcher's unfinished fork, is alive. */
export function runtimeAlive(stateDirectory: string): boolean {
  return runtimeOwner(stateDirectory) !== undefined;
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
  const handover = withholdCredentials(process.env);
  const child = fork(entry, [...args], {
    detached: true,
    stdio: ["pipe", "ignore", "ignore", "ipc"],
    // A capped young generation keeps the start-up burst from leaving 32 MB of new space committed
    // (measured ~30 MB off the idle runtime). V8's memory reducer stays on: its one idle pass gives
    // back the old space a plugin-heavy start grows (measured 427 -> 193 MB with 40 plugins).
    execArgv: ["--max-semi-space-size=1"],
    // The runtime loads the same kind of module graph: the client's compile cache saves it a quarter of its start.
    env: { ...handover.env, ...compileCacheEnvironment() },
  });
  handover.send(child.stdin);
  try {
    const record = { pid: child.pid, startedAt: Date.now() };
    writeFileSync(startingRecord(stateDirectory), JSON.stringify(record), { mode: 0o600 });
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
 * runtime per state directory; concurrent launchers wait and attach. A launcher that starts or
 * replaces a runtime keeps the launch lease until `attach` (its own connection) finishes. One
 * runtime serves every folder: each window names its own when it opens.
 */
export async function attachOrStartRuntime<T = RuntimeEndpoint>(
  stateDirectory: string,
  workspaceDirectory: string,
  runtimeArgs: readonly string[],
  /** The built runtime to start; found only when one has to be started. */
  entry?: URL,
  attach?: (endpoint: RuntimeEndpoint) => Promise<T>,
  /** Of a window that comes back: gives up, and nothing is started after it or beside another launcher. */
  signal?: AbortSignal,
): Promise<T> {
  const connect = attach ?? ((endpoint: RuntimeEndpoint) => Promise.resolve(endpoint as T));
  const socketPath = resolve(stateDirectory, "runtime.sock");
  const endpoint = {
    socketPath,
    userCredentialPath: resolve(stateDirectory, "runtime-user.token"),
  };
  /** The endpoint of a live runtime, the folder a live pre-shared runtime is bound to, or undefined. */
  const probe = async (): Promise<RuntimeEndpoint | string | undefined> => {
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
    // With no live owner, whatever answers on a leftover pipe name is not the runtime.
    if (!socket || (usesNamedPipes() && !runtimeAlive(stateDirectory))) return undefined;
    if (!(await listening(socketPath))) return undefined;
    // Runtimes from before shared runtimes ignore a window's {workspace} and would edit their own
    // folder: replace one when idle, else refuse. Drop once no such runtime can still be running.
    const served = legacyRuntimeWorkspace(stateDirectory);
    return served === undefined || served === realPath(workspaceDirectory) ? endpoint : served;
  };
  let deadline = Date.now() + LAUNCH_WAIT_MS;
  let lease: PrivateFileLease | undefined;
  let silentSince: number | undefined;
  for (;;) {
    const found = await probe();
    signal?.throwIfAborted();
    if (typeof found === "object") return connect(found);
    const owner = found === undefined ? runtimeOwner(stateDirectory) : undefined;
    if (owner === undefined) {
      try {
        lease = acquirePrivateFileLock(resolve(stateDirectory, "runtime-launch"));
        break;
      } catch (error) {
        if (!(error instanceof PrivateFileBusyError)) {
          if (signal !== undefined) throw error;
          break;
        }
      }
    } else {
      // A starting runtime is waited for, but not for ever: its id may belong to something else now.
      silentSince ??= Date.now();
      const limit = owner.verified ? SILENT_OWNER_MS : UNKNOWN_OWNER_MS;
      if (Date.now() - silentSince >= limit) {
        throw new Error(
          `process ${owner.pid} holds the SyPi runtime in ${stateDirectory} but has not answered for ${limit / 1000} s; stop that process, or delete ${owner.record} if it is not SyPi`,
        );
      }
      deadline = Date.now() + LAUNCH_WAIT_MS;
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `Another SyPi launcher or runtime did not finish starting in ${stateDirectory}; quit it or choose another --state-directory`,
      );
    }
    await delay(50);
  }
  try {
    const found = lease ? await probe() : undefined;
    if (typeof found === "object") return await connect(found);
    if (found !== undefined) {
      const busy = await retireIdle(endpoint);
      if (busy !== undefined) {
        throw new Error(
          `The SyPi runtime using ${stateDirectory} serves ${found} and cannot switch to ${realPath(workspaceDirectory)} because ${busy}; wait for it, or choose another --state-directory`,
        );
      }
      await waitForRuntimeExit(stateDirectory);
    }
    signal?.throwIfAborted();
    await awaitReady(
      forkRuntime(entry ?? findRuntimeEntry(), runtimeArgs, stateDirectory),
      stateDirectory,
    );
    return await connect(endpoint);
  } finally {
    lease?.release();
  }
}

/** `--connect`: the endpoint of a runtime that is already listening; nothing is started or retired. */
export async function connectedRuntime(stateDirectory: string): Promise<RuntimeEndpoint> {
  const socketPath = resolve(stateDirectory, "runtime.sock");
  if (!(await listening(socketPath)))
    throw new Error(
      `no SyPi runtime is listening at ${socketPath}; --connect never starts one, so start it (or your relay) first`,
    );
  return { socketPath, userCredentialPath: resolve(stateDirectory, "runtime-user.token") };
}

/**
 * Asks an idle runtime to exit so it can be replaced or removed; otherwise the reason it refused
 * (a run is active or queued, or another client is attached).
 */
export async function retireIdle(
  endpoint: RuntimeEndpoint,
  /** For a runtime that refused how this client signs in. */
  plainSignIn = false,
): Promise<string | undefined> {
  // Not static imports: only replacing or removing a runtime needs this connection.
  const [{ connectPrivateLocalService }, { createExitPeer }] = await Promise.all([
    import("../../../../packages/client/src/local-connection.ts"),
    import("../../../../packages/client/src/exit-peer.ts"),
  ]);
  const connection = await connectPrivateLocalService({
    socketPath: endpoint.socketPath,
    credentialPath: endpoint.userCredentialPath,
    plainSignIn,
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
  entry?: URL,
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
    child = forkRuntime(entry ?? findRuntimeEntry(), runtimeArgs, stateDirectory);
  } catch (error) {
    lease.release();
    throw error;
  }
  // The lease is kept until the claimer's own connection is on the runtime (see takeEarlyLaunch).
  const ready = awaitReady(child, stateDirectory).then(() => ({
    socketPath,
    userCredentialPath: resolve(stateDirectory, "runtime-user.token"),
  }));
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

/**
 * The early launch for exactly these parameters, claimed once and passed to `attach`; otherwise
 * undefined. Its launch lease is released only once `attach` settles.
 */
export function takeEarlyLaunch<T = RuntimeEndpoint>(
  stateDirectory: string,
  workspaceDirectory: string,
  runtimeArgs: readonly string[],
  attach?: (endpoint: RuntimeEndpoint) => Promise<T>,
): Promise<T> | undefined {
  if (earlyLaunch?.key !== launchKey(stateDirectory, workspaceDirectory, runtimeArgs)) {
    return undefined;
  }
  const { endpoint, lease } = earlyLaunch;
  earlyLaunch = undefined;
  const connect = attach ?? ((ready: RuntimeEndpoint) => Promise.resolve(ready as T));
  return endpoint.then(connect).finally(() => lease.release());
}
