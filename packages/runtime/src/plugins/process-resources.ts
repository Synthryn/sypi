import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { powershellLaunch } from "../commands/windows-job.ts";
import type { PlacementUsage } from "./placement.ts";

const run = promisify(execFile);

/** What one package's process groups hold right now; `cpuPermille` is 1000 for one busy core. */
export interface ProcessResources {
  readonly memoryBytes: number;
  /**
   * `"js"` when a plugin thread's share is its JavaScript heap rather than its resident memory;
   * its child processes still count in full.
   */
  readonly memoryScope?: "js";
  /** Absent on the first reading of a package: CPU needs two. */
  readonly cpuPermille?: number;
}

/** A package's reading, keyed by who it belongs to. */
export interface PackageResources extends ProcessResources {
  readonly origin: string;
  readonly packageId: string;
  /** Reasons of the package's open keep-alive holds; absent when none is open. */
  readonly holds?: readonly string[];
}

/** `ps` prints CPU time as `[d-][h:]m:s[.cs]`. */
export function cpuSeconds(text: string): number {
  const [days, clock] = text.includes("-") ? text.split("-") : ["0", text];
  return (
    Number(days) * 86_400 +
    (clock ?? "").split(":").reduce((sum, part) => sum * 60 + Number(part), 0)
  );
}

// One line per process: pid, parent, working set, CPU time and creation time (both in 100 ns).
// `[wmisearcher]` is part of PowerShell itself. Get-CimInstance needs a module, and without a saved
// module cache PowerShell spent over 40 s looking through modules before it ran.
const WINDOWS_PROCESSES = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
([wmisearcher]'SELECT ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate FROM Win32_Process').Get() | ForEach-Object {
  $born = if ($_.CreationDate) { [System.Management.ManagementDateTimeConverter]::ToDateTime($_.CreationDate).Ticks } else { 0 }
  "$($_.ProcessId) $($_.ParentProcessId) $($_.WorkingSetSize) $($_.KernelModeTime + $_.UserModeTime) $born"
}`;

/** The raw process listing; throws when the system cannot give one. */
export async function listProcesses(platform: NodeJS.Platform): Promise<string> {
  const limits = { maxBuffer: 8_388_608 };
  if (platform !== "win32")
    return (await run("ps", ["-axo", "pgid=,rss=,time="], { ...limits, timeout: 2000 })).stdout;
  const { file, args, options } = powershellLaunch(WINDOWS_PROCESSES);
  // PowerShell alone can take seconds to start.
  return (await run(file, args, { ...options, ...limits, timeout: 10_000 })).stdout;
}

interface GroupTotal {
  rss: number;
  cpu: number;
}

/** `ps` rows added up by process group; `rss` in KiB. */
function posixGroups(table: string): ReadonlyMap<number, GroupTotal> {
  const byGroup = new Map<number, GroupTotal>();
  for (const line of table.split("\n")) {
    const [pgid, rss, time] = line.trim().split(/\s+/u);
    if (pgid === undefined || rss === undefined || time === undefined) continue;
    const entry = byGroup.get(Number(pgid)) ?? { rss: 0, cpu: 0 };
    entry.rss += Number(rss);
    entry.cpu += cpuSeconds(time);
    byGroup.set(Number(pgid), entry);
  }
  return byGroup;
}

/**
 * Windows has no process groups: a group is its first process and everything descended from it.
 * shortcut: a process whose parent already ended is not counted; ask its job object if that matters.
 */
function windowsGroups(table: string, roots: Iterable<number>): ReadonlyMap<number, GroupTotal> {
  const processes = new Map<number, GroupTotal & { readonly born: number }>();
  const children = new Map<number, number[]>();
  for (const line of table.split("\n")) {
    const [pid, parent, bytes, ticks, born] = line.trim().split(/\s+/u).map(Number);
    if (pid === undefined || parent === undefined || born === undefined) continue;
    processes.set(pid, { rss: Number(bytes) / 1024, cpu: Number(ticks) / 10_000_000, born });
    const siblings = children.get(parent);
    if (siblings) siblings.push(pid);
    else children.set(parent, [pid]);
  }
  const groups = new Map<number, GroupTotal>();
  for (const root of roots) {
    if (!processes.has(root)) continue;
    const total = { rss: 0, cpu: 0 };
    const members = new Set([root]);
    for (const pid of members) {
      const found = processes.get(pid);
      if (!found) continue;
      total.rss += found.rss;
      total.cpu += found.cpu;
      // Windows reuses pids: a "child" older than its parent belongs to an earlier owner.
      for (const child of children.get(pid) ?? [])
        if ((processes.get(child)?.born ?? 0) >= found.born) members.add(child);
    }
    groups.set(root, total);
  }
  return groups;
}

/**
 * One process listing per sample (`ps`, or PowerShell on Windows), run only when asked, plus what plugin threads report of themselves.
 * shortcut: Linux `ps` reports whole CPU seconds, so short samples read coarse; read /proc if that matters.
 */
export function createResourceSampler(
  now: () => number = () => performance.now(),
  platform: NodeJS.Platform = process.platform,
  list: (platform: NodeJS.Platform) => Promise<string> = listProcesses,
) {
  let previous = new Map<string, { readonly cpu: number; readonly at: number }>();
  return async (
    /** Package key to what each of its running hosts holds. */
    groups: ReadonlyMap<string, readonly PlacementUsage[]>,
  ): Promise<ReadonlyMap<string, ProcessResources>> => {
    if (groups.size === 0) {
      previous = new Map();
      return new Map();
    }
    let table = "";
    // A thread without children needs no listing.
    const roots = [...groups.values()].flatMap((usages) =>
      usages.flatMap(({ groups: ids }) => ids),
    );
    if (roots.length > 0)
      try {
        table = await list(platform);
      } catch {
        // No listing (or it timed out): the numbers are unavailable, not zero.
        return new Map();
      }
    const byGroup = platform === "win32" ? windowsGroups(table, roots) : posixGroups(table);
    const at = now();
    const next = new Map<string, { readonly cpu: number; readonly at: number }>();
    const result = new Map<string, ProcessResources>();
    for (const [key, usages] of groups) {
      const found = usages.flatMap(({ groups: ids }) => ids.flatMap((id) => byGroup.get(id) ?? []));
      const threads = usages.flatMap(({ thread }) => thread ?? []);
      if (found.length === 0 && threads.length === 0) continue;
      const cpu =
        found.reduce((sum, { cpu: seconds }) => sum + seconds, 0) +
        threads.reduce((sum, thread) => sum + thread.cpuSeconds, 0);
      const memoryBytes =
        found.reduce((sum, { rss }) => sum + rss, 0) * 1024 +
        threads.reduce((sum, { heapBytes }) => sum + heapBytes, 0);
      const scope = threads.length > 0 ? { memoryScope: "js" as const } : {};
      const before = previous.get(key);
      next.set(key, { cpu, at });
      result.set(
        key,
        before === undefined || at <= before.at
          ? { memoryBytes, ...scope }
          : {
              memoryBytes,
              ...scope,
              cpuPermille: Math.round(
                (Math.max(0, cpu - before.cpu) * 1_000_000) / (at - before.at),
              ),
            },
      );
    }
    previous = next;
    return result;
  };
}
