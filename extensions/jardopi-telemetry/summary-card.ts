/**
 * jardopi-telemetry/summary-card — the display-only run-summary receipt.
 *
 * Appended once per completed agent run (`agent_settled`) via `pi.appendEntry`
 * as a plain custom entry: a custom entry never participates in
 * `buildSessionContext`, so this receipt is display-only and NEVER re-enters
 * the model's context on later turns (same guarantee jardopi-anthropic-billing's
 * cache-attribution line relies on). Pure formatting lives here so it is
 * testable without a live theme/TUI.
 */
import type { CardSpec, Fg, StyledText } from "../../core/index.ts";

/** Session-entry customType this extension owns. */
export const SUMMARY_ENTRY_TYPE = "jardopi.telemetry.run-summary";

/** One completed run's totals — exactly what the card renders. */
export interface RunSummary {
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly durationMs: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

/** Narrow an entry's `data` (fed as `unknown` by `registerEntryRenderer`). */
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

/** `12m03s` / `45s` — no external dep, single-use so it stays local. */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  if (totalSec < 60) return `${totalSec}s`;
  const minutes = Math.floor(totalSec / 60);
  const seconds = totalSec % 60;
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Build the card spec for a run summary. `fg` is `theme.fg` bound by the caller. */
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
