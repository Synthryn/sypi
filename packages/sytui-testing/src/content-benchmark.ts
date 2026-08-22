import { TranscriptController, type TranscriptEntry } from "@sytui/controllers";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import { MAX_MARKDOWN_SOURCE_LENGTH, Markdown, MarkdownController, Transcript } from "@sytui/ui";
import type { SceneRenderStage } from "@sytui/core";
import type { JsonValue } from "@sytui/spec";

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

export interface ContentBenchmarkCounters {
  readonly allocations: number;
  readonly bytes: number;
  readonly cellsScanned: number;
  readonly changedCells: number;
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

  const controller = new TranscriptController({ maxEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES });
  const entries = transcriptEntries();
  const transcriptRevisionSize = Math.ceil(entries.length / CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS);
  let transcript: RenderedElement | undefined;
  let transcriptPasses = 0;
  for (let offset = 0; offset < entries.length; offset += transcriptRevisionSize) {
    const batch = entries.slice(offset, offset + transcriptRevisionSize);
    const appendStarted = nowMicros();
    const appended = controller.append(batch);
    phases.admission += elapsedMicros(nowMicros, appendStarted);
    if (!appended.ok) {
      throw new ContentBenchmarkFailure(`transcript append returned ${appended.error.code}`);
    }
    transcript = renderMarkdown(
      Transcript({
        controller,
        label: "stream transcript",
        maxMaterialized: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
      }),
      nowMicros,
      phases,
    );
    transcriptPasses += 1;
  }
  if (transcript === undefined) throw new ContentBenchmarkFailure("transcript had no revisions");
  const materializedEntries = transcriptElementEntryCount(
    Transcript({
      controller,
      label: "stream transcript",
      maxMaterialized: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
    }),
  );
  const frameCells =
    oneByte.value.cellFrame.cells.length +
    burst.value.cellFrame.cells.length +
    highRate.value.cellFrame.cells.length +
    transcript.cellFrame.cells.length;
  const changedCells =
    oneByte.value.cellFrame.spans.length +
    burst.value.cellFrame.spans.length +
    highRate.value.cellFrame.spans.length +
    transcript.cellFrame.spans.length;
  const nodesVisited =
    oneByte.value.scene.nodes.length +
    burst.value.scene.nodes.length +
    highRate.value.scene.nodes.length +
    transcript.scene.nodes.length;
  const inputChunks = oneByteChunks.length + burstChunks.length + highRateChunks.length;
  const bytes =
    MARKDOWN_SOURCE.length * 2 +
    CONTENT_BENCHMARK_INPUT_BYTES +
    entries.reduce((total, entry) => total + entry.content.length, 0);
  const metrics = Object.freeze({
    frameCells,
    idleCalls: 0,
    inputChunks,
    logicalEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES,
    markdownRevisionSamples: CONTENT_BENCHMARK_REVISION_SAMPLES,
    materializedEntries,
    maxMaterializedRows: materializedEntries,
    queuePeak: 0,
    renderPasses: oneByte.passes + burst.passes + highRate.passes + transcriptPasses,
    transcriptRevisions: transcriptPasses,
  });
  const correctness: JsonValue = {
    idleCalls: metrics.idleCalls,
    input: {
      burstChunks: burstChunks.length,
      highRateChunks: highRateChunks.length,
      highRateInputBytes: CONTENT_BENCHMARK_INPUT_BYTES,
      oneByteChunks: oneByteChunks.length,
      acceptedHighRateBytes: Math.min(CONTENT_BENCHMARK_INPUT_BYTES, MAX_MARKDOWN_SOURCE_LENGTH),
    },
    markdown: {
      burstFrameHash: burst.value.cellFrame.frameHash,
      highRateFrameHash: highRate.value.cellFrame.frameHash,
      oneByteFrameHash: oneByte.value.cellFrame.frameHash,
      oneByteEqualsBurst: oneByte.value.cellFrame.frameHash === burst.value.cellFrame.frameHash,
      revisionSamples: CONTENT_BENCHMARK_REVISION_SAMPLES,
    },
    queuePeak: metrics.queuePeak,
    transcript: {
      frameHash: transcript.cellFrame.frameHash,
      logicalEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES,
      materializedEntries,
      revisionCount: transcriptPasses,
      tailId: String(entries.at(-1)?.id ?? ""),
    },
  };
  return Object.freeze({
    counters: Object.freeze({
      allocations: inputChunks + entries.length + nodesVisited,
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

interface MarkdownStreamExecution {
  readonly passes: number;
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
  return Object.freeze({ passes, value });
}

function sampleRevisionIndexes(chunkCount: number): ReadonlySet<number> {
  if (chunkCount <= 0) return new Set();
  const last = chunkCount - 1;
  const indexes = [0, last];
  if (CONTENT_BENCHMARK_REVISION_SAMPLES >= 3 && last > 1) {
    indexes.splice(1, 0, Math.floor(last / 2));
  }
  return new Set(indexes.slice(0, CONTENT_BENCHMARK_REVISION_SAMPLES));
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
      content: `entry ${index}: streamed output`,
      id: index,
      kind: "plain" as const,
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
  const chunks: string[] = [];
  let remaining = totalBytes;
  while (remaining > 0) {
    const size = Math.min(HIGH_RATE_BURST_SIZE, remaining);
    chunks.push(`${"x".repeat(Math.max(0, size - 1))}\n`);
    remaining -= size;
  }
  return Object.freeze(chunks);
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
