import { describe, expect, it } from "vitest";

import {
  CONTENT_BENCHMARK_INPUT_BYTES,
  CONTENT_BENCHMARK_LOGICAL_ENTRIES,
  CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
  CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS,
  runPublicContentBenchmark,
} from "../src/content-benchmark.ts";

function stepClock(): () => number {
  let now = 0;
  return (): number => {
    now += 1;
    return now;
  };
}

describe("public Markdown and Transcript benchmark", () => {
  it("uses append-only Markdown and bounded Transcript revisions", () => {
    const execution = runPublicContentBenchmark(stepClock());

    expect(execution.correctness).toMatchObject({
      idleCalls: 0,
      markdown: {
        burstEqualsSource: true,
        oneByteEqualsBurst: true,
        oneByteEqualsSource: true,
      },
      queuePeak: 0,
      transcript: {
        controllerMaterializedEntries: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
        logicalEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES,
        materializationCalls: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
        materializedEntries: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
        revisionCount: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
        renderedRevisions: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
      },
    });
    expect(execution.metrics).toMatchObject({
      idleCalls: 0,
      markdownRenderedRevisions: 8,
      markdownSurfaceRevisions: 377,
      materializedEntries: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
      maxMaterializedRows: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
      queuePeak: 0,
      renderPasses: 8 + CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
      transcriptControllerMaterializedEntries: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
      transcriptMaterializationCalls: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
      transcriptRenderedRevisions: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
      transcriptRevisions: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
    });
    expect(execution.metrics.inputBytes).toBe(execution.counters.bytes);
    expect(execution.metrics.acceptedInputBytes).toBeLessThan(execution.metrics.inputBytes);
    expect(execution.metrics.markdownRevisions).toBeGreaterThan(0);
    expect(execution.metrics.markdownParsedChunks).toBeGreaterThan(0);
    expect(execution.metrics.markdownParsedCharacters).toBeGreaterThan(0);
    expect(execution.metrics.transcriptChangedRevisions).toBeGreaterThanOrEqual(
      CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS,
    );
    expect(execution.correctness).toMatchObject({
      input: {
        acceptedHighRateBytes: 262_144,
        highRateInputBytes: CONTENT_BENCHMARK_INPUT_BYTES,
        sourceRevisionChunks: 4,
      },
      markdown: {
        highRateParsedCharacters: 262_144,
        highRateParsedChunks: 64,
        highRateRevisions: 245,
        highRateSurfaceRevisions: 245,
        oneByteEqualsBurst: true,
        oneByteParsedChunks: 124,
        oneByteRevisions: 124,
        oneByteSurfaceRevisions: 124,
        sourceRevisions: 4,
        sourceSurfaceRevisions: 4,
      },
      transcript: {
        controllerMaterializedEntries: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
        logicalEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES,
        materializationCalls: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
        materializedEntries: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
        revisionCount: CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS * 2,
      },
    });
    expect(execution.counters.allocations).toBe(execution.counters.nodesVisited);
    expect(execution.counters.bytes).toBeGreaterThan(CONTENT_BENCHMARK_INPUT_BYTES);
    expect(execution.counters.queuePeak).toBe(0);
  }, 120_000);

  it("repeats deterministic content evidence with an injected clock", () => {
    const first = runPublicContentBenchmark(stepClock());
    const second = runPublicContentBenchmark(stepClock());

    expect(first.variant).toBe(second.variant);
    expect(first.correctness).toEqual(second.correctness);
    expect(first.metrics).toEqual(second.metrics);
    expect(first.counters).toEqual(second.counters);
  }, 120_000);
});
