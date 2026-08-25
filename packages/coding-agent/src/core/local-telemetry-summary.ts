export const TELEMETRY_SUMMARY_ENTRY_TYPE = "sypi.telemetry.run-summary";

export interface LocalTelemetrySummary {
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly durationMs: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export function isLocalTelemetrySummary(value: unknown): value is LocalTelemetrySummary {
  if (typeof value !== "object" || value === null) return false;
  const summary = value as Record<string, unknown>;
  return (
    typeof summary["turnCount"] === "number" &&
    typeof summary["toolCallCount"] === "number" &&
    typeof summary["durationMs"] === "number" &&
    typeof summary["costUsd"] === "number" &&
    typeof summary["inputTokens"] === "number" &&
    typeof summary["outputTokens"] === "number"
  );
}

export function formatTelemetryDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

function plural(value: number, singular: string): string {
  return `${value} ${singular}${value === 1 ? "" : "s"}`;
}

export function renderLocalTelemetrySummary(summary: LocalTelemetrySummary): string[] {
  return [
    "telemetry: run summary",
    `${plural(summary.turnCount, "turn")} | ${plural(summary.toolCallCount, "tool call")} | ${formatTelemetryDuration(summary.durationMs)}`,
    `$${summary.costUsd.toFixed(4)} | ${summary.inputTokens.toLocaleString("en-US")} in / ${summary.outputTokens.toLocaleString("en-US")} out tokens`,
  ];
}
