import { fork } from "node:child_process";
import { realpathSync } from "node:fs";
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

/** The CLI's runtime owns a separate session, so closing a terminal cannot kill admitted work. */
export async function attachOrStartRuntime(
  stateDirectory: string,
  workspaceDirectory: string,
  args: readonly string[],
  runtimeEntry = new URL("../../../../packages/runtime/src/main.js", import.meta.url),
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

async function startRuntime(args: readonly string[], runtimeEntry: URL): Promise<void> {
  const runtimeArgs = args.filter((_arg, index) => {
    return !UI_FLAGS.includes(args[index] ?? "") && !UI_FLAGS.includes(args[index - 1] ?? "");
  });
  const child = fork(runtimeEntry, runtimeArgs, {
    detached: true,
    stdio: ["ignore", "ignore", "ignore", "ipc"],
    execArgv: [],
  });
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
