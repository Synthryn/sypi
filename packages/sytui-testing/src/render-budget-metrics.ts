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
    inputBytes?: number;
    acceptedInputBytes?: number;
    markdownRevisionSamples?: number;
    markdownSurfaceRevisions?: number;
    markdownRenderedRevisions?: number;
    markdownRevisions?: number;
    markdownParsedChunks?: number;
    markdownParsedCharacters?: number;
    transcriptMaterializationCalls?: number;
    transcriptControllerMaterializedEntries?: number;
    transcriptRenderedRevisions?: number;
    transcriptChangedRevisions?: number;
    transcriptRevisions?: number;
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
  merged.inputBytes = sumOptional(target.inputBytes, source.inputBytes);
  merged.acceptedInputBytes = sumOptional(target.acceptedInputBytes, source.acceptedInputBytes);
  merged.markdownRevisionSamples = sumOptional(
    target.markdownRevisionSamples,
    source.markdownRevisionSamples,
  );
  merged.markdownSurfaceRevisions = sumOptional(
    target.markdownSurfaceRevisions,
    source.markdownSurfaceRevisions,
  );
  merged.markdownRenderedRevisions = sumOptional(
    target.markdownRenderedRevisions,
    source.markdownRenderedRevisions,
  );
  merged.markdownRevisions = sumOptional(target.markdownRevisions, source.markdownRevisions);
  merged.markdownParsedChunks = sumOptional(
    target.markdownParsedChunks,
    source.markdownParsedChunks,
  );
  merged.markdownParsedCharacters = sumOptional(
    target.markdownParsedCharacters,
    source.markdownParsedCharacters,
  );
  merged.transcriptMaterializationCalls = sumOptional(
    target.transcriptMaterializationCalls,
    source.transcriptMaterializationCalls,
  );
  merged.transcriptControllerMaterializedEntries = maxOptional(
    target.transcriptControllerMaterializedEntries,
    source.transcriptControllerMaterializedEntries,
  );
  merged.transcriptRenderedRevisions = sumOptional(
    target.transcriptRenderedRevisions,
    source.transcriptRenderedRevisions,
  );
  merged.transcriptChangedRevisions = sumOptional(
    target.transcriptChangedRevisions,
    source.transcriptChangedRevisions,
  );
  merged.transcriptRevisions = sumOptional(target.transcriptRevisions, source.transcriptRevisions);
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
  if (metrics.inputBytes !== undefined) value.inputBytes = metrics.inputBytes;
  if (metrics.acceptedInputBytes !== undefined) {
    value.acceptedInputBytes = metrics.acceptedInputBytes;
  }
  if (metrics.markdownRevisionSamples !== undefined) {
    value.markdownRevisionSamples = metrics.markdownRevisionSamples;
  }
  if (metrics.markdownSurfaceRevisions !== undefined) {
    value.markdownSurfaceRevisions = metrics.markdownSurfaceRevisions;
  }
  if (metrics.markdownRenderedRevisions !== undefined) {
    value.markdownRenderedRevisions = metrics.markdownRenderedRevisions;
  }
  if (metrics.markdownRevisions !== undefined) value.markdownRevisions = metrics.markdownRevisions;
  if (metrics.markdownParsedChunks !== undefined) {
    value.markdownParsedChunks = metrics.markdownParsedChunks;
  }
  if (metrics.markdownParsedCharacters !== undefined) {
    value.markdownParsedCharacters = metrics.markdownParsedCharacters;
  }
  if (metrics.transcriptMaterializationCalls !== undefined) {
    value.transcriptMaterializationCalls = metrics.transcriptMaterializationCalls;
  }
  if (metrics.transcriptControllerMaterializedEntries !== undefined) {
    value.transcriptControllerMaterializedEntries = metrics.transcriptControllerMaterializedEntries;
  }
  if (metrics.transcriptRenderedRevisions !== undefined) {
    value.transcriptRenderedRevisions = metrics.transcriptRenderedRevisions;
  }
  if (metrics.transcriptChangedRevisions !== undefined) {
    value.transcriptChangedRevisions = metrics.transcriptChangedRevisions;
  }
  if (metrics.transcriptRevisions !== undefined) {
    value.transcriptRevisions = metrics.transcriptRevisions;
  }
  return Object.freeze(value);
}

function sumOptional(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined && right === undefined) return undefined;
  return Math.min(Number.MAX_SAFE_INTEGER, (left ?? 0) + (right ?? 0));
}

function maxOptional(left: number | undefined, right: number | undefined): number | undefined {
  if (left === undefined && right === undefined) return undefined;
  return Math.max(left ?? 0, right ?? 0);
}
