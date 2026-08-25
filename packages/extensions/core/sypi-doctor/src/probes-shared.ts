/**
 * sypi-doctor/probes-shared — primitives every probe module depends on
 * (health enum, result shape, duration/byte formatting). Kept dependency-free
 * within the probe set so `probes.ts` can import both this file and the
 * domain probe modules without a cycle.
 */

export type Health = "ok" | "warn" | "fail";

export interface ProbeResult {
  readonly id: string;
  readonly title: string;
  readonly health: Health;
  readonly summary: string;
  readonly detail: readonly string[];
}

export type StateHealth = "ok" | "absent" | "corrupt";

export function rollup(healths: readonly Health[]): Health {
  if (healths.includes("fail")) return "fail";
  if (healths.includes("warn")) return "warn";
  return "ok";
}

/** Human duration from ms: `45m`, `2h04`, `3d5h`. Clamped at 0. */
export function formatDuration(ms: number): string {
  const totalMin = Math.max(0, Math.round(ms / 60_000));
  if (totalMin < 60) return `${totalMin}m`;
  const totalHours = Math.floor(totalMin / 60);
  const minutes = totalMin % 60;
  if (totalHours < 24) {
    return minutes > 0 ? `${totalHours}h${String(minutes).padStart(2, "0")}` : `${totalHours}h`;
  }
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d${hours}h` : `${days}d`;
}

/** Human byte size: `842 B`, `3.4 MB`, `12 GB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 ? Math.round(value) : value.toFixed(1)} ${units[unit] ?? "TB"}`;
}
