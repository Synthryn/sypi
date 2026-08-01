export interface RunSummary {
  readonly turnCount: number;
  readonly toolCallCount: number;
  readonly durationMs: number;
  readonly costUsd: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
}

export const SUMMARY_ENTRY_TYPE: "sypi.telemetry.run-summary";
export function formatDuration(milliseconds: number): string;
export function isRunSummary(value: unknown): value is RunSummary;
export function renderSummary(summary: RunSummary): string[];
export default function telemetry(pi: ExtensionAPI): void;
import type { ExtensionAPI } from "@synthryn/sypi-coding-agent/extension-api";
