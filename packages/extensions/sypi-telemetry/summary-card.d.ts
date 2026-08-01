export interface RunSummary {
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly durationMs: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export const SUMMARY_ENTRY_TYPE: "sypi.telemetry.run-summary";
export function isRunSummary(value: unknown): value is RunSummary;
export function formatDuration(milliseconds: number): string;
export function renderSummary(summary: RunSummary): string[];
