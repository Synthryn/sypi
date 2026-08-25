/**
 * Central timing instrumentation for startup profiling.
 * Enable with SYPI_TIMING=1 environment variable.
 */

const ENABLED = process.env["SYPI_TIMING"] === "1";
interface TimingNamespace {
  timings: Array<{ label: string; ms: number }>;
  lastTime: number;
}

type TimingLabel = "main" | "extensions";

const timingNamespaces = new Map<TimingLabel, TimingNamespace>();

export function resetTimings(namespace: TimingLabel = "main"): void {
  if (!ENABLED) return;
  timingNamespaces.set(namespace, { timings: [], lastTime: Date.now() });
}

export function time(label: string, namespace: TimingLabel = "main"): void {
  if (!ENABLED) return;
  const now = Date.now();

  if (!timingNamespaces.has(namespace)) {
    resetTimings(namespace);
  }

  const timingNamespace = timingNamespaces.get(namespace);
  if (!timingNamespace) return;
  timingNamespace.timings.push({ label, ms: now - timingNamespace.lastTime });
  timingNamespace.lastTime = now;
}

function printTimingGroup(title: string, timings: TimingNamespace["timings"]): void {
  const printableTimings = timings.filter((timing) => timing.ms >= 0);
  if (printableTimings.length === 0) return;
  const total = printableTimings.reduce((sum, timing) => sum + timing.ms, 0);
  const lines = [
    `\n--- ${title} ---`,
    ...printableTimings.map((timing) => `  ${timing.label}: ${timing.ms}ms`),
    `  TOTAL: ${total}ms`,
    `${"-".repeat(title.length + 8)}\n`,
  ];
  process.stderr.write(lines.join("\n"));
}

export function printTimings(): void {
  if (!ENABLED) return;
  for (const [namespace, timingNamespace] of timingNamespaces) {
    printTimingGroup(`Startup Timings: ${namespace}`, timingNamespace.timings);
  }
}
