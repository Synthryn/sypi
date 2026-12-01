import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);

/** What one package's process groups hold right now; `cpuPermille` is 1000 for one busy core. */
export interface ProcessResources {
  readonly memoryBytes: number;
  /** Absent on the first reading of a package: CPU needs two. */
  readonly cpuPermille?: number;
}

/** A package's reading, keyed by who it belongs to. */
export interface PackageResources extends ProcessResources {
  readonly origin: string;
  readonly packageId: string;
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
 * Reads resident memory and CPU of whole process groups with one `ps` call per sample. It keeps
 * only the previous reading of each package, and runs only when asked: no timer of its own.
 * shortcut: Linux `ps` reports whole CPU seconds, so short samples there read coarse; read /proc if that matters.
 */
export function createResourceSampler(now: () => number = () => performance.now()) {
  let previous = new Map<string, { readonly cpu: number; readonly at: number }>();
  return async (
    /** Package key to the process-group ids (the owned anchors' pids) of its running hosts. */
    groups: ReadonlyMap<string, readonly number[]>,
  ): Promise<ReadonlyMap<string, ProcessResources>> => {
    if (groups.size === 0) {
      previous = new Map();
      return new Map();
    }
    let table: string;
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
    for (const [key, pids] of groups) {
      const found = pids.flatMap((pid) => byGroup.get(pid) ?? []);
      if (found.length === 0) continue;
      const cpu = found.reduce((sum, { cpu: seconds }) => sum + seconds, 0);
      const memoryBytes = found.reduce((sum, { rss }) => sum + rss, 0) * 1024;
      const before = previous.get(key);
      next.set(key, { cpu, at });
      result.set(
        key,
        before === undefined || at <= before.at
          ? { memoryBytes }
          : {
              memoryBytes,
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
