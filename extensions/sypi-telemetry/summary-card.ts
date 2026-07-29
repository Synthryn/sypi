/**
 * sypi-telemetry/summary-card: the display-only run-summary receipt.
 * Appended as a custom entry, which never participates in `buildSessionContext`,
 * so it never re-enters the model's context on later turns.
 */
import type { CardSpec } from "../../core/tui/card.ts";
import type { Fg } from "../../core/card.ts";
import type { StyledText } from "../../core/tui/span.ts";

export const SUMMARY_ENTRY_TYPE = "sypi.telemetry.run-summary";

export interface RunSummary {
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly durationMs: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export function isRunSummary(value: unknown): value is RunSummary {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r["turnCount"] === "number" &&
    typeof r["toolCallCount"] === "number" &&
    typeof r["durationMs"] === "number" &&
    typeof r["costUsd"] === "number" &&
    typeof r["inputTokens"] === "number" &&
    typeof r["outputTokens"] === "number"
  );
}

/** `12m03s` / `45s`; no external dep, single-use so it stays local. */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

export function buildSummarySpec(summary: RunSummary, fg: Fg): CardSpec {
  const body: StyledText[] = [
    `${plural(summary.turnCount, "turn")} · ${plural(summary.toolCallCount, "tool call")} · ${formatDuration(summary.durationMs)}`,
    `$${summary.costUsd.toFixed(4)} · ${summary.inputTokens.toLocaleString("en-US")} in / ${summary.outputTokens.toLocaleString("en-US")} out tokens`,
  ];
  return {
    title: "telemetry: run summary",
    body,
    fg,
  };
}
