export const SUMMARY_ENTRY_TYPE = "sypi.telemetry.run-summary";

export function isRunSummary(value) {
  if (typeof value !== "object" || value === null) return false;
  const summary = value;
  return (
    typeof summary.turnCount === "number" &&
    typeof summary.toolCallCount === "number" &&
    typeof summary.durationMs === "number" &&
    typeof summary.costUsd === "number" &&
    typeof summary.inputTokens === "number" &&
    typeof summary.outputTokens === "number"
  );
}

export function formatDuration(ms) {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

function plural(value, singular) {
  return `${value} ${singular}${value === 1 ? "" : "s"}`;
}

/** Render without host-private TUI helpers, so package owns its presentation. */
export function renderSummary(summary) {
  return [
    "telemetry: run summary",
    `${plural(summary.turnCount, "turn")} | ${plural(summary.toolCallCount, "tool call")} | ${formatDuration(summary.durationMs)}`,
    `$${summary.costUsd.toFixed(4)} | ${summary.inputTokens.toLocaleString("en-US")} in / ${summary.outputTokens.toLocaleString("en-US")} out tokens`,
  ];
}
