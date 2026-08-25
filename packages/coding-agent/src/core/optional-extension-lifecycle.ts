import { lstatSync, readdirSync, rmSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { readProfileBlock, type EffectiveProfileOptions } from "./profile.ts";

const DEFAULT_TRANSPILE_CACHE_MB = 32;
const BYTES_PER_MB = 1024 * 1024;
interface ScheduledSweep {
  generation: number;
  timer: ReturnType<typeof setTimeout>;
}

const scheduledSweeps = new Map<string, ScheduledSweep>();

export interface OptionalExtensionLifecycleOptions extends EffectiveProfileOptions {
  readonly disabledExtensionPaths: readonly string[];
  readonly notify?: (message: string, level: "warning") => void;
}

function extensionName(path: string): string {
  const file = basename(path);
  const stem = file.slice(0, file.length - extname(file).length);
  return stem === "index" ? basename(dirname(path)) : stem;
}

function stringArray(value: unknown): readonly string[] | undefined {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string")
    ? value
    : undefined;
}

function transpileCacheLimit(options: EffectiveProfileOptions): number {
  const declared = readProfileBlock(options, "ext")?.["transpileCacheMb"];
  return typeof declared === "number" && Number.isFinite(declared) && declared >= 0
    ? declared
    : DEFAULT_TRANSPILE_CACHE_MB;
}

function disabledExtensionWarning(options: OptionalExtensionLifecycleOptions): string | undefined {
  const names = [...new Set(options.disabledExtensionPaths.map(extensionName))].toSorted();
  if (names.length === 0) return undefined;
  const gate = readProfileBlock(options, "extensions");
  const whitelist = stringArray(gate?.["enabled"]) !== undefined;
  const why = whitelist
    ? "this profile's extension whitelist does not name them"
    : "this profile disables them";
  return `extensions installed but not running: ${names.join(", ")} - ${why}, update the active profile in Settings`;
}

/** Trim the extension transpilation cache without requiring the optional installer extension. */
export function sweepOptionalExtensionCache(agentDir: string, maxMb: number): string[] {
  if (!Number.isFinite(maxMb) || maxMb <= 0) return [];
  const directory = join(agentDir, "sypi", "cache", "transpile");
  let names: string[];
  try {
    names = readdirSync(directory);
  } catch {
    return [];
  }
  const entries: Array<{ name: string; size: number; mtimeMs: number }> = [];
  let total = 0;
  for (const name of names) {
    try {
      const stat = lstatSync(join(directory, name));
      if (!stat.isFile()) continue;
      entries.push({ name, size: stat.size, mtimeMs: stat.mtimeMs });
      total += stat.size;
    } catch {
      // A concurrent cache writer may replace an entry while it is inspected.
    }
  }
  const budget = maxMb * BYTES_PER_MB;
  if (total <= budget) return [];
  const removed: string[] = [];
  for (const entry of [...entries].toSorted((left, right) => left.mtimeMs - right.mtimeMs)) {
    if (total <= budget) break;
    try {
      rmSync(join(directory, entry.name), { force: true });
      total -= entry.size;
      removed.push(entry.name);
    } catch {
      // The next session can retry an entry that became unreadable.
    }
  }
  return removed;
}

/** Apply optional-extension diagnostics and cache policy before extension session_start handlers run. */
export function runOptionalExtensionLifecycle(options: OptionalExtensionLifecycleOptions): void {
  const warning = disabledExtensionWarning(options);
  if (warning !== undefined) options.notify?.(warning, "warning");
  const limit = transpileCacheLimit(options);
  const previous = scheduledSweeps.get(options.agentDir);
  if (previous !== undefined) clearTimeout(previous.timer);
  const generation = (previous?.generation ?? 0) + 1;
  const timer = setTimeout(() => {
    const scheduled = scheduledSweeps.get(options.agentDir);
    if (scheduled?.generation !== generation || scheduled.timer !== timer) return;
    scheduledSweeps.delete(options.agentDir);
    sweepOptionalExtensionCache(options.agentDir, limit);
  }, 0).unref();
  scheduledSweeps.set(options.agentDir, { generation, timer });
}
