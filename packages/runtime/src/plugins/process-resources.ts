import { execFile } from "node:child_process";
import { promisify } from "node:util";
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

/**
 * Reads resident memory and CPU of whole process groups with one `ps` call per sample, plus what
 * plugin threads report of themselves. It keeps only the previous reading of each package, and
 * runs only when asked: no timer of its own.
 * shortcut: Linux `ps` reports whole CPU seconds, so short samples there read coarse; read /proc if that matters.
 */
export function createResourceSampler(now: () => number = () => performance.now()) {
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
    // A thread without children needs no `ps`.
    if ([...groups.values()].some((usages) => usages.some(({ groups: ids }) => ids.length > 0)))
      try {
        table = (
          await run("ps", ["-axo", "pgid=,rss=,time="], { timeout: 2000, maxBuffer: 8_388_608 })
        ).stdout;
      } catch {
        // No `ps` (or it timed out): the numbers are unavailable, not zero.
        return new Map();
      }
    const byGroup = new Map<number, { rss: number; cpu: number }>();
    for (const line of table.split("\n")) {
      const [pgid, rss, time] = line.trim().split(/\s+/u);
      if (pgid === undefined || rss === undefined || time === undefined) continue;
      const entry = byGroup.get(Number(pgid)) ?? { rss: 0, cpu: 0 };
      entry.rss += Number(rss);
      entry.cpu += cpuSeconds(time);
      byGroup.set(Number(pgid), entry);
    }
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
