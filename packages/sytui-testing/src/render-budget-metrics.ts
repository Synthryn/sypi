import type { JsonValue } from "@sytui/spec";

import type { RenderBudgetMetrics } from "./render-budgets.ts";

export function addRenderMetrics(
  target: RenderBudgetMetrics | undefined,
  source: RenderBudgetMetrics | undefined,
): RenderBudgetMetrics {
  if (source === undefined) throw new Error("render workload omitted deterministic metrics");
  if (target === undefined) return source;
  const merged: {
    frameCells: number;
    maxMaterializedRows: number;
    renderPasses: number;
    queuePeak?: number;
    idleCalls?: number;
    logicalEntries?: number;
    materializedEntries?: number;
    inputChunks?: number;
  } = {
    frameCells: Math.min(Number.MAX_SAFE_INTEGER, target.frameCells + source.frameCells),
    maxMaterializedRows: Math.max(target.maxMaterializedRows, source.maxMaterializedRows),
    renderPasses: Math.min(Number.MAX_SAFE_INTEGER, target.renderPasses + source.renderPasses),
  };
  if (target.queuePeak !== undefined || source.queuePeak !== undefined) {
    merged.queuePeak = Math.max(target.queuePeak ?? 0, source.queuePeak ?? 0);
  }
  if (target.idleCalls !== undefined || source.idleCalls !== undefined) {
    merged.idleCalls = Math.min(
      Number.MAX_SAFE_INTEGER,
      (target.idleCalls ?? 0) + (source.idleCalls ?? 0),
    );
  }
  if (target.logicalEntries !== undefined || source.logicalEntries !== undefined) {
    merged.logicalEntries = Math.max(target.logicalEntries ?? 0, source.logicalEntries ?? 0);
  }
  if (target.materializedEntries !== undefined || source.materializedEntries !== undefined) {
    merged.materializedEntries = Math.max(
      target.materializedEntries ?? 0,
      source.materializedEntries ?? 0,
    );
  }
  if (target.inputChunks !== undefined || source.inputChunks !== undefined) {
    merged.inputChunks = Math.min(
      Number.MAX_SAFE_INTEGER,
      (target.inputChunks ?? 0) + (source.inputChunks ?? 0),
    );
  }
  return Object.freeze(merged);
}

export function metricsJson(metrics: RenderBudgetMetrics | null): JsonValue {
  if (metrics === null) return null;
  const value: Record<string, JsonValue> = {
    frameCells: metrics.frameCells,
    maxMaterializedRows: metrics.maxMaterializedRows,
    renderPasses: metrics.renderPasses,
  };
  if (metrics.queuePeak !== undefined) value.queuePeak = metrics.queuePeak;
  if (metrics.idleCalls !== undefined) value.idleCalls = metrics.idleCalls;
  if (metrics.logicalEntries !== undefined) value.logicalEntries = metrics.logicalEntries;
  if (metrics.materializedEntries !== undefined) {
    value.materializedEntries = metrics.materializedEntries;
  }
  if (metrics.inputChunks !== undefined) value.inputChunks = metrics.inputChunks;
  return Object.freeze(value);
}
