import { TranscriptController, type TranscriptEntry } from "@sytui/controllers";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import type { SceneRenderStage } from "@sytui/core";
import type { JsonValue } from "@sytui/spec";

import {
  MAX_MARKDOWN_SOURCE_LENGTH,
  Markdown,
  MarkdownController,
  Transcript,
} from "./content-benchmark-surfaces.ts";

export const CONTENT_BENCHMARK_VARIANT = "one-byte-and-high-rate-streaming-markdown";
export const CONTENT_BENCHMARK_LOGICAL_ENTRIES = 10_000;
export const CONTENT_BENCHMARK_MATERIALIZED_ENTRIES = 64;
export const CONTENT_BENCHMARK_INPUT_BYTES = 1_000_000;
export const CONTENT_BENCHMARK_REVISION_SAMPLES = 2;
export const CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS = 2;

const VIEWPORT = Object.freeze({ columns: 120, rows: 40 });
const MARKDOWN_SOURCE =
  "# streamed answer\n\nA **bounded** answer with *Unicode* and [a safe link](https://example.com).\n\n```ts\nconst answer = 42;\n```";
const BURST_SIZE = 32;
const HIGH_RATE_BURST_SIZE = 4_096;
const HIGH_RATE_MARKDOWN_FILL = " bounded".repeat(192);

export interface ContentBenchmarkCounters {
  /** Scene-shape evidence from the rendered frames; not allocator telemetry. */
  readonly allocations: number;
  /** Bytes supplied to the public content surfaces. */
  readonly bytes: number;
  /** Cells examined by the renderer across sampled frames. */
  readonly cellsScanned: number;
  /** Changed spans emitted by the renderer across sampled frames. */
  readonly changedCells: number;
  /** Scene nodes visited by the renderer across sampled frames. */
  readonly nodesVisited: number;
  /** Direct component renders have no hidden scheduler queue. */
  readonly queuePeak: number;
  readonly writeCalls: number;
}

export interface ContentBenchmarkMetrics {
  readonly frameCells: number;
  readonly maxMaterializedRows: number;
  readonly renderPasses: number;
  readonly queuePeak: number;
  readonly idleCalls: number;
  readonly logicalEntries: number;
  readonly materializedEntries: number;
  readonly markdownRevisionSamples: number;
  readonly inputChunks: number;
  readonly transcriptRevisions: number;
}

export interface ContentBenchmarkExecution {
  readonly variant: typeof CONTENT_BENCHMARK_VARIANT;
  readonly correctness: JsonValue;
  readonly phaseMicros: Readonly<Record<SceneRenderStage, number>>;
  readonly counters: ContentBenchmarkCounters;
  readonly metrics: ContentBenchmarkMetrics;
}

export class ContentBenchmarkFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ContentBenchmarkFailure";
  }
}

/**
 * Exercises the public Markdown and Transcript surfaces without the host
 * scheduler. The direct renderer makes queue and idle evidence explicit: no
 * hidden queue is admitted and no idle wait is used to make the result pass.
 */
export function runPublicContentBenchmark(nowMicros: () => number): ContentBenchmarkExecution {
  const phases = emptyPhases();
  const markdown = runMarkdownBenchmark(nowMicros, phases);
  const transcript = runTranscriptBenchmark(nowMicros, phases);
  const frameCells =
    markdown.oneByte.value.cellFrame.cells.length +
    markdown.burst.value.cellFrame.cells.length +
    markdown.highRate.value.cellFrame.cells.length +
    markdown.source.cellFrame.cells.length +
    transcript.value.cellFrame.cells.length;
  const changedCells =
    markdown.oneByte.value.cellFrame.spans.length +
    markdown.burst.value.cellFrame.spans.length +
    markdown.highRate.value.cellFrame.spans.length +
    markdown.source.cellFrame.spans.length +
    transcript.value.cellFrame.spans.length;
  const nodesVisited =
    markdown.oneByte.value.scene.nodes.length +
    markdown.burst.value.scene.nodes.length +
    markdown.highRate.value.scene.nodes.length +
    markdown.source.scene.nodes.length +
    transcript.value.scene.nodes.length;
  const inputChunks =
    markdown.oneByteChunks.length + markdown.burstChunks.length + markdown.highRateChunks.length;
  const markdownInputBytes =
    markdown.oneByteChunks.reduce((total, chunk) => total + chunk.length, 0) +
    markdown.burstChunks.reduce((total, chunk) => total + chunk.length, 0) +
    markdown.highRateChunks.reduce((total, chunk) => total + chunk.length, 0) +
    MARKDOWN_SOURCE.length;
  const bytes =
    markdownInputBytes +
    transcript.entries.reduce((total, entry) => total + entry.content.length, 0);
  const metrics = Object.freeze({
    frameCells,
    idleCalls: 0,
    inputChunks,
    logicalEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES,
    markdownRevisionSamples: CONTENT_BENCHMARK_REVISION_SAMPLES,
    materializedEntries: transcript.materializedEntries,
    maxMaterializedRows: transcript.materializedEntries,
    queuePeak: 0,
    renderPasses:
      markdown.oneByte.passes +
      markdown.burst.passes +
      markdown.highRate.passes +
      markdown.sourcePasses +
      transcript.passes,
    transcriptRevisions: transcript.passes,
  });
  const correctness: JsonValue = {
    idleCalls: metrics.idleCalls,
    input: {
      burstChunks: markdown.burstChunks.length,
      highRateChunks: markdown.highRateChunks.length,
      highRateInputBytes: CONTENT_BENCHMARK_INPUT_BYTES,
      oneByteChunks: markdown.oneByteChunks.length,
      acceptedHighRateBytes: Math.min(CONTENT_BENCHMARK_INPUT_BYTES, MAX_MARKDOWN_SOURCE_LENGTH),
    },
    markdown: {
      burstFrameHash: markdown.burst.value.cellFrame.frameHash,
      highRateFrameHash: markdown.highRate.value.cellFrame.frameHash,
      oneByteFrameHash: markdown.oneByte.value.cellFrame.frameHash,
      oneByteEqualsBurst:
        markdown.oneByte.value.cellFrame.frameHash === markdown.burst.value.cellFrame.frameHash,
      oneByteEqualsSource:
        markdown.oneByte.value.cellFrame.frameHash === markdown.source.cellFrame.frameHash,
      burstEqualsSource:
        markdown.burst.value.cellFrame.frameHash === markdown.source.cellFrame.frameHash,
      revisionSamples: CONTENT_BENCHMARK_REVISION_SAMPLES,
      sourceFrameHash: markdown.source.cellFrame.frameHash,
    },
    queuePeak: metrics.queuePeak,
    transcript: {
      frameHash: transcript.value.cellFrame.frameHash,
      logicalEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES,
      materializedEntries: transcript.materializedEntries,
      revisionCount: transcript.passes,
      tailId: String(transcript.entries.at(-1)?.id ?? ""),
    },
  };
  return Object.freeze({
    counters: Object.freeze({
      allocations: nodesVisited,
      bytes,
      cellsScanned: frameCells,
      changedCells,
      nodesVisited,
      queuePeak: metrics.queuePeak,
      writeCalls: metrics.renderPasses,
    }),
    correctness,
    metrics,
    phaseMicros: Object.freeze(phases),
    variant: CONTENT_BENCHMARK_VARIANT,
  });
}

interface MarkdownBenchmarkExecution {
  readonly burst: MarkdownStreamExecution;
  readonly burstChunks: readonly string[];
  readonly highRate: MarkdownStreamExecution;
  readonly highRateChunks: readonly string[];
  readonly oneByte: MarkdownStreamExecution;
  readonly oneByteChunks: readonly string[];
  readonly source: RenderedElement;
  readonly sourcePasses: number;
}

function runMarkdownBenchmark(
  nowMicros: () => number,
  phases: Record<SceneRenderStage, number>,
): MarkdownBenchmarkExecution {
  const oneByteChunks = MARKDOWN_SOURCE.split("");
  const burstChunks = chunkText(MARKDOWN_SOURCE, BURST_SIZE);
  const highRateChunks = highRateChunksFor(CONTENT_BENCHMARK_INPUT_BYTES);
  const oneByte = renderMarkdownStream(oneByteChunks, "one-byte stream", true, nowMicros, phases);
  const burst = renderMarkdownStream(burstChunks, "burst stream", true, nowMicros, phases);
  const highRate = renderMarkdownStream(
    highRateChunks,
    "high-rate stream",
    false,
    nowMicros,
    phases,
  );
  const sourceRevision = renderMarkdownSourceRevisions(
    chunkText(MARKDOWN_SOURCE, BURST_SIZE),
    "source revision",
    nowMicros,
    phases,
  );
  if (
    oneByte.source !== MARKDOWN_SOURCE ||
    burst.source !== MARKDOWN_SOURCE ||
    sourceRevision.source !== MARKDOWN_SOURCE
  ) {
    throw new ContentBenchmarkFailure("append-only Markdown source was not retained exactly");
  }
  return Object.freeze({
    burst,
    burstChunks,
    highRate,
    highRateChunks,
    oneByte,
    oneByteChunks,
    source: sourceRevision.value,
    sourcePasses: sourceRevision.passes,
  });
}

interface TranscriptBenchmarkExecution {
  readonly entries: readonly TranscriptEntry[];
  readonly materializedEntries: number;
  readonly passes: number;
  readonly value: RenderedElement;
}

function runTranscriptBenchmark(
  nowMicros: () => number,
  phases: Record<SceneRenderStage, number>,
): TranscriptBenchmarkExecution {
  const controller = new TranscriptController({ maxEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES });
  const entries = transcriptEntries();
  const transcriptRevisionSize = Math.ceil(entries.length / CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS);
  let value: RenderedElement | undefined;
  let passes = 0;
  for (let offset = 0; offset < entries.length; offset += transcriptRevisionSize) {
    const batch = entries.slice(offset, offset + transcriptRevisionSize);
    const appendStarted = nowMicros();
    const appended = controller.append(batch);
    phases.admission += elapsedMicros(nowMicros, appendStarted);
    if (!appended.ok) {
      throw new ContentBenchmarkFailure(`transcript append returned ${appended.error.code}`);
    }
    value = renderMarkdown(
      Transcript({
        controller,
        label: "stream transcript",
        maxMaterialized: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
      }),
      nowMicros,
      phases,
    );
    passes += 1;
  }
  if (value === undefined) throw new ContentBenchmarkFailure("transcript had no revisions");
  const materializedEntries = transcriptElementEntryCount(
    Transcript({
      controller,
      label: "stream transcript",
      maxMaterialized: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
    }),
  );
  return Object.freeze({ entries, materializedEntries, passes, value });
}

interface MarkdownStreamExecution {
  readonly passes: number;
  readonly source: string;
  readonly value: RenderedElement;
}

function renderMarkdownStream(
  chunks: readonly string[],
  label: string,
  streaming: boolean,
  nowMicros: () => number,
  phases: Record<SceneRenderStage, number>,
): MarkdownStreamExecution {
  const controller = new MarkdownController();
  const revisions: string[] = [];
  const sampledRevisions = sampleRevisionIndexes(chunks.length);
  let value: RenderedElement | undefined;
  let passes = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (chunk === undefined) continue;
    revisions.push(chunk);
    const element = Markdown({ controller, chunks: revisions, label, streaming });
    if (sampledRevisions.has(index)) {
      value = renderMarkdown(element, nowMicros, phases);
      passes += 1;
    }
  }
  if (value === undefined) throw new ContentBenchmarkFailure(`${label} stream had no chunks`);
  return Object.freeze({ passes, source: controller.snapshot.source, value });
}

function renderMarkdownSourceRevisions(
  chunks: readonly string[],
  label: string,
  nowMicros: () => number,
  phases: Record<SceneRenderStage, number>,
): MarkdownStreamExecution {
  const controller = new MarkdownController();
  const sampledRevisions = sampleRevisionIndexes(chunks.length);
  let source = "";
  let value: RenderedElement | undefined;
  let passes = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (chunk === undefined) continue;
    source += chunk;
    const element = Markdown({ controller, source, label, streaming: true });
    if (sampledRevisions.has(index)) {
      value = renderMarkdown(element, nowMicros, phases);
      passes += 1;
    }
  }
  if (value === undefined) throw new ContentBenchmarkFailure(`${label} source had no revisions`);
  return Object.freeze({ passes, source: controller.snapshot.source, value });
}

function sampleRevisionIndexes(chunkCount: number): ReadonlySet<number> {
  if (chunkCount <= 0) return new Set<number>();
  const last = chunkCount - 1;
  const indexes = [0, last];
  if (CONTENT_BENCHMARK_REVISION_SAMPLES >= 3 && last > 1) {
    indexes.splice(1, 0, Math.floor(last / 2));
  }
  return new Set<number>(indexes.slice(0, CONTENT_BENCHMARK_REVISION_SAMPLES));
}

function renderMarkdown(
  element: UIElement,
  nowMicros: () => number,
  phases: Record<SceneRenderStage, number>,
): RenderedElement {
  const started = nowMicros();
  const rendered = renderElement(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: VIEWPORT,
  });
  phases.composition += elapsedMicros(nowMicros, started);
  if (!rendered.ok)
    throw new ContentBenchmarkFailure(`public content render failed: ${rendered.error.code}`);
  return rendered.value;
}

function transcriptEntries(): readonly TranscriptEntry[] {
  return Object.freeze(
    Array.from({ length: CONTENT_BENCHMARK_LOGICAL_ENTRIES }, (_, index) => ({
      content: `## entry ${index}\n\nstreamed **output** with [details](https://example.com/entry/${index})`,
      id: index,
      kind: "markdown" as const,
      role: index % 2 === 0 ? ("assistant" as const) : ("tool" as const),
    })),
  );
}

function transcriptElementEntryCount(element: UIElement): number {
  return element.children.filter(hasListItemRole).length;
}

function hasListItemRole(element: UIElement): boolean {
  const semantics = element.props.semantics;
  if (semantics === null || typeof semantics !== "object" || Array.isArray(semantics)) {
    return false;
  }
  if (!("role" in semantics)) return false;
  const role = semantics.role;
  return role === "listitem";
}

function chunkText(source: string, size: number): readonly string[] {
  const chunks: string[] = [];
  for (let offset = 0; offset < source.length; offset += size) {
    chunks.push(source.slice(offset, offset + size));
  }
  return Object.freeze(chunks);
}

function highRateChunksFor(totalBytes: number): readonly string[] {
  let source = "";
  let index = 0;
  while (source.length < totalBytes) {
    source += highRateMarkdownBlock(index);
    index += 1;
  }
  return chunkText(source.slice(0, totalBytes), HIGH_RATE_BURST_SIZE);
}

function highRateMarkdownBlock(index: number): string {
  return `## event ${index}\n\nassistant update ${index}: **bounded** *stream* [details](https://example.com/event/${index})${HIGH_RATE_MARKDOWN_FILL}\n\n`;
}

function emptyPhases(): Record<SceneRenderStage, number> {
  return {
    admission: 0,
    composition: 0,
    interaction: 0,
    layout: 0,
    unicode: 0,
  };
}

function elapsedMicros(nowMicros: () => number, started: number): number {
  return Math.max(0, Math.round(nowMicros() - started));
}
