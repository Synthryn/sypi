import { readdirSync, readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { disableWasmCodeGcOnNode24 } from "../wasm-code-gc.ts";
import type { OwnedCommandCleanup, OwnedCommandResult } from "../commands/process-runner.ts";
import { registerSession, sessionRegistryDirectory } from "../commands/session-registry.ts";
import {
  type HostPlacement,
  type PlacedSession,
  type PluginLaunch,
  processPlacement,
} from "./placement.ts";
import { realPath } from "../../../protocol/src/real-path.ts";

export interface ThreadPlacementOptions {
  /** Old-generation heap ceiling per plugin thread; reaching it ends only that thread. */
  readonly maxOldGenerationSizeMb?: number;
  /** How long SIGTERM handlers get before the thread and its children are killed. */
  readonly terminationGraceMs?: number;
  /** How long stop waits in all, grace included, for the thread and its child groups to end. */
  readonly cleanupBudgetMs?: number;
  /** A child alive this long is listed in the registry; shorter-lived ones never cost a `ps`. */
  readonly registerAfterMs?: number;
}

const MAX_STDERR_BYTES = 4096;
const MAX_PENDING_STDIN_BYTES = 131072;
const bootstrap = new URL("./worker-bootstrap.ts", import.meta.url);
const node = realPath(process.execPath);

/** Whether `pgid` still has a member that can run; a zombie-only group has none. */
const groupLive = (pgid: number): boolean => {
  try {
    process.kill(-pgid, 0);
  } catch {
    // macOS refuses a signal to a zombie-only group with EPERM.
    return false;
  }
  // Linux signals a zombie-only group successfully, so its members' states decide.
  return process.platform !== "linux" || linuxGroupRuns(pgid);
};
const linuxGroupRuns = (pgid: number): boolean => {
  for (const name of readdirSync("/proc")) {
    if (!/^\d+$/u.test(name)) continue;
    let stat: string;
    try {
      stat = readFileSync(`/proc/${name}/stat`, "utf8");
    } catch {
      continue; // Exited since the listing.
    }
    // "pid (comm) state ppid pgrp ...": comm may hold spaces and parentheses.
    const [state, , pgrp] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (Number(pgrp) === pgid && state !== "Z" && state !== "X") return true;
  }
  return false;
};

const signalGroup = (pgid: number, signal: NodeJS.Signals): boolean => {
  try {
    process.kill(-pgid, signal);
    return true;
  } catch {
    return false;
  }
};

/**
 * One worker thread per Node entry, inside the runtime process; other entries keep
 * processPlacement. Children the plugin starts get their own process groups, which are tracked,
 * listed in the registry while they live, and killed when the plugin stops or exits.
 * process.cwd() and a child's default cwd are the plugin directory, but raw relative fs paths and
 * an explicit relative spawn cwd resolve against the runtime's working directory.
 */
export function threadPlacement(options: ThreadPlacementOptions = {}): HostPlacement {
  const settings = {
    maxOldGenerationSizeMb: options.maxOldGenerationSizeMb ?? 256,
    terminationGraceMs: options.terminationGraceMs ?? 150,
    cleanupBudgetMs: options.cleanupBudgetMs ?? 1000,
    registerAfterMs: options.registerAfterMs ?? 1000,
  };
  return {
    start(launch) {
      const at = launch.argv.findIndex((arg) => !arg.startsWith("-"));
      // Node flags such as --v8-pool-size configure a process, not a thread.
      return launch.executable === node && at >= 0
        ? startThread(launch, launch.argv.slice(at), settings)
        : processPlacement.start(launch);
    },
  };
}

function startThread(
  launch: PluginLaunch,
  argv: readonly string[],
  settings: Required<ThreadPlacementOptions>,
): PlacedSession {
  const registry = sessionRegistryDirectory(launch.stateRoot);
  disableWasmCodeGcOnNode24();
  const worker = new Worker(bootstrap, {
    argv: [...argv],
    workerData: { cwd: launch.cwd },
    // A private copy holding only the plugin's allowlist, as its own process would get.
    env: { ...launch.env },
    stdin: true,
    stdout: true,
    stderr: true,
    resourceLimits: { maxOldGenerationSizeMb: settings.maxOldGenerationSizeMb },
  });
  if (worker.stdin === null) throw new Error("worker stdin unavailable");
  const { stdin, stdout, stderr: errors } = worker;
  const children = new Map<number, { timer?: NodeJS.Timeout; unregister?: () => void }>();
  const forget = (pgid: number) => {
    const child = children.get(pgid);
    if (!child) return;
    clearTimeout(child.timer);
    child.unregister?.();
    children.delete(pgid);
  };
  worker.on("message", (message: { sypiChild?: number; sypiChildExit?: number }) => {
    const started = message.sypiChild;
    if (typeof started === "number") {
      const child: { timer?: NodeJS.Timeout; unregister?: () => void } = {};
      child.timer = setTimeout(() => {
        // Recording the start time lets a later runtime tell this child from a reused pid.
        if (children.get(started) === child)
          child.unregister = registerSession(registry, started, true);
      }, settings.registerAfterMs).unref();
      children.set(started, child);
    } else if (typeof message.sypiChildExit === "number") forget(message.sypiChildExit);
  });

  const stderr: Buffer[] = [];
  let stderrBytes = 0;
  let stderrTruncated = false;
  stdout.on("data", launch.onStdout);
  errors.on("data", (chunk: Buffer) => {
    const room = MAX_STDERR_BYTES - stderrBytes;
    if (chunk.length > room) stderrTruncated = true;
    if (room > 0) {
      stderr.push(chunk.subarray(0, room));
      stderrBytes += Math.min(room, chunk.length);
    }
  });
  let failure: string | undefined;
  // An unhandled error event on a Worker would throw in the runtime.
  worker.on("error", (error) => (failure ??= String(error)));
  stdin.on("error", () => void stop());

  const exited = new Promise<{ code: number | null; signal: null }>((done) =>
    worker.once("exit", (code) => done({ code, signal: null })),
  );
  let inputClosed = false;
  let pendingBytes = 0;
  let stopRequested = false;
  let signalSent: "SIGTERM" | "SIGKILL" | null = null;

  /** The tracked groups still live once `ms` has passed or all have ended. */
  const waitForChildren = async (ms: number): Promise<number[]> => {
    const deadline = Date.now() + ms;
    let live = [...children.keys()].filter(groupLive);
    while (live.length > 0 && Date.now() < deadline) {
      await delay(20);
      live = live.filter(groupLive);
    }
    return live;
  };
  const retire = async (): Promise<OwnedCommandResult> => {
    // One budget covers the whole retirement, the grace included.
    const deadline = Date.now() + settings.cleanupBudgetMs;
    const left = () => Math.max(0, deadline - Date.now());
    const grace = Math.min(settings.terminationGraceMs, settings.cleanupBudgetMs);
    // Children that end while the thread lives are reaped by it; after it ends they stay zombies
    // until the runtime exits.
    for (const pgid of children.keys()) if (signalGroup(pgid, "SIGTERM")) signalSent ??= "SIGTERM";
    const graced = await Promise.race([exited.then(() => true), delay(grace, false)]);
    if (!graced) {
      // Killed first, so a thread that is not stuck reaps them before it is ended.
      for (const pgid of children.keys()) if (signalGroup(pgid, "SIGKILL")) signalSent = "SIGKILL";
      const reapBy = Date.now() + Math.min(settings.terminationGraceMs, left());
      while (children.size > 0 && Date.now() < reapBy) await delay(10);
      signalSent = "SIGKILL";
      void worker.terminate();
    }
    let live = await waitForChildren(graced ? Math.min(grace, left()) : 0);
    for (const pgid of live) if (signalGroup(pgid, "SIGKILL")) signalSent = "SIGKILL";
    const ended = await Promise.race([exited, delay(left(), null)]);
    live = await waitForChildren(left());
    for (const pgid of children.keys()) if (!live.includes(pgid)) forget(pgid);
    const cleanup: OwnedCommandCleanup =
      ended && live.length === 0
        ? {
            status: "complete",
            scope: "posix-process-group-only",
            groupEmpty: true,
            stdioClosed: true,
            detachedDescendants: "not_certified",
            signalSent,
          }
        : {
            status: "incomplete",
            scope: "posix-process-group-only",
            groupEmpty: live.length === 0,
            stdioClosed: ended !== null,
            detachedDescendants: "not_certified",
            signalSent,
          };
    return {
      status: stopRequested ? "cancelled" : "exited",
      exitCode: ended?.code ?? null,
      signal: null,
      cleanup,
      stdout: Buffer.alloc(0),
      stderr: Buffer.concat(stderr),
      stdoutTruncated: false,
      stderrTruncated,
      ...(failure === undefined ? {} : { error: failure }),
    };
  };
  let retired = false;
  let finish: ((result: Promise<OwnedCommandResult>) => void) | undefined;
  const completed = new Promise<OwnedCommandResult>((done) => {
    finish = done;
  });
  // stop hands back `completed` itself, as the process runner does, so whatever an owner chained
  // on `completed` (the host's lease release) runs before stop's caller resumes.
  const settle = () => {
    if (!retired) {
      retired = true;
      finish?.(retire());
    }
    return completed;
  };
  void exited.then(settle);
  function stop(): Promise<OwnedCommandResult> {
    if (!retired) {
      stopRequested = true;
      inputClosed = true;
      stdin.destroy();
      // Signals reach only the runtime's main thread, so the plugin's SIGTERM handlers run here.
      worker.postMessage("SIGTERM", []);
      signalSent = "SIGTERM";
    }
    return settle();
  }

  return {
    // The thread has no pid or process group of its own.
    pid: undefined,
    exited,
    completed,
    write(bytes) {
      if (inputClosed || bytes.length + pendingBytes > MAX_PENDING_STDIN_BYTES)
        return Promise.reject(new Error("stdin closed or capacity exceeded"));
      pendingBytes += bytes.length;
      return new Promise<void>((accept, reject) => {
        stdin.write(bytes, (error) => {
          pendingBytes -= bytes.length;
          if (error) reject(error);
          else accept();
        });
      });
    },
    closeInput() {
      inputClosed = true;
      stdin.end();
    },
    stop,
    async usage() {
      const reading = Promise.all([worker.getHeapStatistics(), worker.cpuUsage()]);
      // Both reject only once the thread has ended: then it holds nothing to report.
      const [heap, cpu] = await reading.catch(() => []);
      if (!heap || !cpu) return undefined;
      return {
        groups: [...children.keys()],
        thread: {
          heapBytes: heap.used_heap_size + heap.external_memory,
          cpuSeconds: (cpu.user + cpu.system) / 1_000_000,
        },
      };
    },
  };
}
