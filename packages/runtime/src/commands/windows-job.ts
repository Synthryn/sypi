import { spawn, type ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import { win32 } from "node:path";
import { createInterface } from "node:readline";
import { commandHost, systemRoot } from "./command-platform.ts";

/**
 * Windows has no process groups, and `taskkill /T` misses the children of a parent that has gone.
 * A job object holds every process a command starts, and kill-on-close ends them all once its
 * handle closes: when asked, when this helper's input closes, or when either process dies. One
 * Windows PowerShell per runtime holds the handles, as Node cannot without a native addon.
 */
const HELPER = String.raw`
$ErrorActionPreference = 'Stop'
[Console]::Out.WriteLine('step load')
# Named by path, so that a cold machine does not search every module for Add-Type first.
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility"
[Console]::Out.WriteLine('step compile')
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
public static class SyPiJobs {
  [StructLayout(LayoutKind.Sequential)] struct Basic {
    public long ProcessTime, JobTime; public uint Flags; public UIntPtr MinSet, MaxSet;
    public uint ActiveLimit; public UIntPtr Affinity; public uint Priority, Scheduling;
  }
  [StructLayout(LayoutKind.Sequential)] struct Io { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct Extended {
    public Basic Basic; public Io Io; public UIntPtr ProcessMemory, JobMemory, PeakProcess, PeakJob;
  }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr security, string name);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref Extended info, int length);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, IntPtr info, int length, IntPtr written);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool TerminateJobObject(IntPtr job, uint code);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);
  static readonly Dictionary<string, IntPtr> jobs = new Dictionary<string, IntPtr>();

  static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }

  static void Add(string id, int pid) {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    Check(job != IntPtr.Zero);
    try {
      Extended info = new Extended();
      info.Basic.Flags = 0x2000;
      Check(SetInformationJobObject(job, 9, ref info, Marshal.SizeOf(typeof(Extended))));
      IntPtr process = OpenProcess(0x0101, false, pid);
      Check(process != IntPtr.Zero);
      try { Check(AssignProcessToJobObject(job, process)); } finally { CloseHandle(process); }
    } catch { CloseHandle(job); throw; }
    jobs.Add(id, job);
  }

  static int Count(IntPtr job, int excluded) {
    int size = 8 + 4096 * IntPtr.Size;
    IntPtr list = Marshal.AllocHGlobal(size);
    try {
      Check(QueryInformationJobObject(job, 3, list, size, IntPtr.Zero));
      int count = 0;
      int listed = Marshal.ReadInt32(list, 4);
      for (int i = 0; i < listed; i++) {
        int pid = (int)Marshal.ReadIntPtr(list, 8 + i * IntPtr.Size).ToInt64();
        if (pid == excluded) continue;
        try { if (Process.GetProcessById(pid).ProcessName != "conhost") count++; }
        catch (ArgumentException) { }
        catch (InvalidOperationException) { }
      }
      return count;
    } finally { Marshal.FreeHGlobal(list); }
  }

  public static void Serve() {
    Console.Out.WriteLine("ready");
    string line;
    while ((line = Console.In.ReadLine()) != null) {
      string[] part = line.Split(' ');
      string reply = "0";
      try {
        if (part[1] == "add") Add(part[2], int.Parse(part[3]));
        else if (part[1] == "count") reply = Count(jobs[part[2]], int.Parse(part[3])).ToString();
        else if (part[1] == "kill") Check(TerminateJobObject(jobs[part[2]], 1));
        else if (part[1] == "close") { CloseHandle(jobs[part[2]]); jobs.Remove(part[2]); }
        else throw new ArgumentException("unknown request");
        Console.Out.WriteLine(part[0] + " ok " + reply);
      } catch (Exception error) {
        Console.Out.WriteLine(part[0] + " fail " + error.Message.Replace('\r', ' ').Replace('\n', ' '));
      }
    }
  }
}
'@
[SyPiJobs]::Serve()
`;

/** How long the helper may stay silent while starting: each step it reports starts this again. */
const START_STEP_TIMEOUT_MS = 30_000;
const REPLY_TIMEOUT_MS = 10_000;

/** One command's processes. */
export interface ProcessJob {
  /** Processes still in the job, leaving out `excluded`. */
  count(excluded?: number): Promise<number>;
  kill(): Promise<void>;
  close(): void;
}

export interface ProcessJobs {
  /** Rejects when no helper can be started; nothing may run then. */
  ready(): Promise<void>;
  /** A new job holding `pid`, which must not have started anything yet. */
  add(pid: number): Promise<ProcessJob>;
}

interface Waiting {
  readonly resolve: (value: string) => void;
  readonly reject: (error: Error) => void;
  readonly timer: NodeJS.Timeout;
}

/** Windows PowerShell running `script`, with modules loaded from the Windows folder only. */
export function powershellLaunch(script: string) {
  const root = systemRoot();
  if (root === undefined) throw new Error("SystemRoot is not set");
  const system = win32.join(root, "System32");
  const powershell = win32.join(system, "WindowsPowerShell", "v1.0");
  const { env } = commandHost();
  return {
    file: win32.join(powershell, "powershell.exe"),
    args: [
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-EncodedCommand",
      Buffer.from(script, "utf16le").toString("base64"),
    ],
    options: {
      cwd: system,
      env: {
        SystemRoot: root,
        TEMP: env["TEMP"],
        TMP: env["TMP"],
        PSModulePath: win32.join(powershell, "Modules"),
      },
      windowsHide: true,
    },
  };
}

function startHelper(): ChildProcess {
  const { file, args, options } = powershellLaunch(HELPER);
  return spawn(file, args, { ...options, stdio: ["pipe", "pipe", "ignore"] });
}

/** The client of one helper process; a helper that dies is replaced at the next `ready`. */
export function jobHelper(
  start: () => ChildProcess = startHelper,
  options: {
    readonly startStepMs?: number;
    readonly replyMs?: number;
    /** Each step of a start as it is reported, with the time since the start began. */
    readonly onStep?: (step: string, elapsedMs: number) => void;
  } = {},
): ProcessJobs {
  type Helper = {
    readonly started: Promise<void>;
    readonly ask: (request: string) => Promise<string>;
  };
  let helper: Helper | undefined;
  let jobs = 0;

  function launch(): Helper {
    const child = start();
    const startedAt = performance.now();
    let step = "";
    const reached = (name: string): void => {
      step = name;
      options.onStep?.(name, Math.round(performance.now() - startedAt));
    };
    const waiting = new Map<string, Waiting>();
    let requests = 0;
    let dead: Error | undefined;
    // An idle helper must not keep the runtime alive; one being waited on must.
    const hold = (): void => {
      const busy = waiting.size > 0;
      for (const handle of [child, child.stdin as Socket | null, child.stdout as Socket | null])
        if (busy) handle?.ref?.();
        else handle?.unref?.();
    };
    const fail = (reason: string): void => {
      if (dead !== undefined) return;
      const during = waiting.has("ready") && step !== "" ? ` (during its ${step} step)` : "";
      dead = new Error(`the job helper ${reason}${during}`);
      if (helper === current) helper = undefined;
      child.kill();
      for (const entry of waiting.values()) entry.reject(dead);
      waiting.clear();
    };
    const wait = (key: string, ms: number): Promise<string> =>
      new Promise((resolve, reject) => {
        if (dead !== undefined) return reject(dead);
        // A helper that stops answering can no longer be trusted to hold its jobs.
        const timer = setTimeout(() => fail("did not answer in time"), ms);
        const done = <T>(settle: (value: T) => void) => {
          return (value: T): void => {
            clearTimeout(timer);
            settle(value);
          };
        };
        waiting.set(key, { resolve: done(resolve), reject: done(reject), timer });
        hold();
      });
    child.on("error", (error) => fail(`could not start: ${error.message}`));
    child.on("exit", () => fail("exited"));
    child.stdin?.on("error", () => fail("closed its input"));
    if (child.stdout)
      createInterface({ input: child.stdout }).on("line", (line) => {
        const [key = "", status, ...rest] = line.trim().split(" ");
        if (key === "step") {
          reached(status ?? "");
          waiting.get("ready")?.timer.refresh();
          return;
        }
        const entry = waiting.get(key);
        if (entry === undefined) return;
        if (key === "ready") reached(key);
        waiting.delete(key);
        hold();
        if (key === "ready" || status === "ok") entry.resolve(rest.join(" "));
        else entry.reject(new Error(rest.join(" ")));
      });
    const current: Helper = {
      started: wait("ready", options.startStepMs ?? START_STEP_TIMEOUT_MS).then(() => undefined),
      ask(request) {
        const key = String(++requests);
        const reply = wait(key, options.replyMs ?? REPLY_TIMEOUT_MS);
        if (dead === undefined) child.stdin?.write(`${key} ${request}\n`);
        return reply;
      },
    };
    return current;
  }

  const running = (): Helper => (helper ??= launch());
  return {
    ready: async () => running().started,
    async add(pid) {
      const owner = running();
      await owner.started;
      const id = String(++jobs);
      await owner.ask(`add ${id} ${pid}`);
      return {
        count: async (excluded = 0) => Number(await owner.ask(`count ${id} ${excluded}`)),
        kill: async () => {
          await owner.ask(`kill ${id}`);
        },
        close: () => {
          owner.ask(`close ${id}`).catch(() => {});
        },
      };
    },
  };
}

let shared: ProcessJobs | undefined;

/** The runtime's one helper; tests pass their own. */
export function processJobs(): ProcessJobs {
  return (shared ??= jobHelper());
}

export function setProcessJobs(next?: ProcessJobs): void {
  shared = next;
}

type StdinTaker = (write: (text: string) => void, end: () => void) => void;

/** Gives the caller a stdin now; what it writes reaches the process when there is one. */
export function heldStdin<T extends { readonly onStdin?: StdinTaker | undefined }>(
  input: T,
  give: StdinTaker,
): T {
  const queued: string[] = [];
  let closed = false;
  let to: { write(text: string): void; end(): void } | undefined;
  give(
    (text) => {
      if (closed) return;
      if (to) to.write(text);
      else queued.push(text);
    },
    () => {
      closed = true;
      to?.end();
    },
  );
  return {
    ...input,
    onStdin(write, end) {
      to = { write, end };
      for (const text of queued.splice(0)) write(text);
      if (closed) end();
    },
  };
}
