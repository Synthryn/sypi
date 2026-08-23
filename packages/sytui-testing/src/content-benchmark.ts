import {
  TranscriptController,
  type TranscriptEntry,
  type TranscriptWindow,
} from "@sytui/controllers";
import { renderElement, type RenderedElement, type UIElement } from "@sytui/jsx";
import type { SceneRenderStage } from "@sytui/core";
import type { JsonValue } from "@sytui/spec";
import { Markdown, MarkdownController, Transcript } from "@sytui/ui";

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
const TEXT_ENCODER = new TextEncoder();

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
  /** UTF-8 bytes supplied to the Markdown and Transcript controllers. */
  readonly inputBytes: number;
  /** UTF-8 bytes retained after each public controller's bound is applied. */
  readonly acceptedInputBytes: number;
  readonly frameCells: number;
  readonly maxMaterializedRows: number;
  readonly renderPasses: number;
  readonly queuePeak: number;
  readonly idleCalls: number;
  readonly logicalEntries: number;
  readonly materializedEntries: number;
  readonly markdownRevisionSamples: number;
  /** Public Markdown elements created for every attempted stream revision. */
  readonly markdownSurfaceRevisions: number;
  /** Public Markdown frames rendered at deterministic sample points. */
  readonly markdownRenderedRevisions: number;
  /** Revisions observed across the bounded Markdown streams. */
  readonly markdownRevisions: number;
  readonly markdownParsedChunks: number;
  readonly markdownParsedCharacters: number;
  readonly inputChunks: number;
  /** Public TranscriptController windows materialized during append revisions. */
  readonly transcriptMaterializationCalls: number;
  /** Largest window returned by the public TranscriptController. */
  readonly transcriptControllerMaterializedEntries: number;
  /** Transcript frames rendered after both append and keyed update revisions. */
  readonly transcriptRenderedRevisions: number;
  /** Rendered transcript revisions whose public frame changed from the prior revision. */
  readonly transcriptChangedRevisions: number;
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
  const frameMetrics = contentFrameMetrics(markdown, transcript);
  const markdownSummary = summarizeMarkdown(markdown);
  const bytes = markdownSummary.inputBytes + transcript.bytes;
  const metrics = Object.freeze({
    acceptedInputBytes: markdownSummary.acceptedInputBytes + transcript.bytes,
    frameCells: frameMetrics.frameCells,
    inputBytes: bytes,
    idleCalls: 0,
    inputChunks: markdownSummary.inputChunks,
    logicalEntries: transcript.logicalEntries,
    markdownParsedCharacters: markdownSummary.parsedCharacters,
    markdownParsedChunks: markdownSummary.parsedChunks,
    markdownRenderedRevisions: markdownSummary.renderedRevisions,
    markdownRevisionSamples: markdownSummary.revisionSamples,
    markdownRevisions: markdownSummary.revisions,
    markdownSurfaceRevisions: markdownSummary.surfaceRevisions,
    materializedEntries: transcript.materializedEntries,
    maxMaterializedRows: transcript.materializedEntries,
    queuePeak: 0,
    renderPasses: markdownSummary.renderPasses + transcript.passes,
    transcriptControllerMaterializedEntries: transcript.controllerMaterializedEntries,
    transcriptChangedRevisions: transcript.changedRevisions,
    transcriptMaterializationCalls: transcript.materializationCalls,
    transcriptRenderedRevisions: transcript.renderedRevisions,
    transcriptRevisions: transcript.revisions,
  });
  const correctness = contentCorrectness(markdown, transcript, metrics);
  const changedCells = frameMetrics.changedCells;
  const nodesVisited = frameMetrics.nodesVisited;
  return Object.freeze({
    counters: Object.freeze({
      allocations: nodesVisited,
      bytes,
      cellsScanned: frameMetrics.frameCells,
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
  readonly sourceChunks: readonly string[];
  readonly source: RenderedElement;
  readonly sourceAcceptedBytes: number;
  readonly sourceInputBytes: number;
  readonly sourceParsedCharacters: number;
  readonly sourceParsedChunks: number;
  readonly sourceRenderedRevisions: number;
  readonly sourceRevisions: number;
  readonly sourceSurfaceRevisions: number;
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
  const sourceChunks = chunkText(MARKDOWN_SOURCE, BURST_SIZE);
  const sourceRevision = renderMarkdownSourceRevisions(
    sourceChunks,
    MARKDOWN_SOURCE,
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
  if (
    oneByte.revisions !== oneByteChunks.length ||
    burst.revisions !== burstChunks.length ||
    sourceRevision.revisions !== sourceChunks.length
  ) {
    throw new ContentBenchmarkFailure(
      "Markdown controller revisions did not match accepted chunks",
    );
  }
  if (
    oneByte.surfaceRevisions !== oneByteChunks.length ||
    burst.surfaceRevisions !== burstChunks.length ||
    highRate.surfaceRevisions !== highRateChunks.length ||
    sourceRevision.surfaceRevisions !== sourceChunks.length
  ) {
    throw new ContentBenchmarkFailure("Markdown component was not created for every stream update");
  }
  return Object.freeze({
    burst,
    burstChunks,
    highRate,
    highRateChunks,
    oneByte,
    oneByteChunks,
    sourceChunks,
    sourceAcceptedBytes: sourceRevision.acceptedBytes,
    sourceInputBytes: sourceRevision.inputBytes,
    sourceParsedCharacters: sourceRevision.parsedCharacters,
    sourceParsedChunks: sourceRevision.parsedChunks,
    sourceRenderedRevisions: sourceRevision.renderedRevisions,
    sourceRevisions: sourceRevision.revisions,
    sourceSurfaceRevisions: sourceRevision.surfaceRevisions,
    source: sourceRevision.value,
    sourcePasses: sourceRevision.passes,
  });
}

interface TranscriptBenchmarkExecution {
  readonly bytes: number;
  readonly changedRevisions: number;
  readonly controllerMaterializedEntries: number;
  readonly entries: readonly TranscriptEntry[];
  readonly logicalEntries: number;
  readonly materializationCalls: number;
  readonly materializedEntries: number;
  readonly passes: number;
  readonly renderedRevisions: number;
  readonly revisions: number;
  readonly value: RenderedElement;
}

class BenchmarkTranscriptController extends TranscriptController {
  private lastMaterializedWindowValue: TranscriptWindow | undefined;
  private materializationCallsValue = 0;
  private maxMaterializedEntriesValue = 0;

  get lastMaterializedWindow(): TranscriptWindow | undefined {
    return this.lastMaterializedWindowValue;
  }

  get materializationCalls(): number {
    return this.materializationCallsValue;
  }

  get maxMaterializedEntries(): number {
    return this.maxMaterializedEntriesValue;
  }

  override materialize(limit: number, offset = 0): TranscriptWindow {
    const window = super.materialize(limit, offset);
    this.lastMaterializedWindowValue = window;
    this.materializationCallsValue += 1;
    this.maxMaterializedEntriesValue = Math.max(
      this.maxMaterializedEntriesValue,
      window.entries.length,
    );
    return window;
  }
}

interface ContentFrameMetrics {
  readonly changedCells: number;
  readonly frameCells: number;
  readonly nodesVisited: number;
}

function contentFrameMetrics(
  markdown: MarkdownBenchmarkExecution,
  transcript: TranscriptBenchmarkExecution,
): ContentFrameMetrics {
  const frames = [
    markdown.oneByte.value,
    markdown.burst.value,
    markdown.highRate.value,
    markdown.source,
    transcript.value,
  ];
  return Object.freeze({
    changedCells: frames.reduce((total, frame) => total + frame.cellFrame.spans.length, 0),
    frameCells: frames.reduce((total, frame) => total + frame.cellFrame.cells.length, 0),
    nodesVisited: frames.reduce((total, frame) => total + frame.scene.nodes.length, 0),
  });
}

interface MarkdownSummary {
  readonly acceptedInputBytes: number;
  readonly inputBytes: number;
  readonly inputChunks: number;
  readonly parsedCharacters: number;
  readonly parsedChunks: number;
  readonly renderedRevisions: number;
  readonly renderPasses: number;
  readonly revisions: number;
  readonly revisionSamples: number;
  readonly surfaceRevisions: number;
}

function summarizeMarkdown(markdown: MarkdownBenchmarkExecution): MarkdownSummary {
  const streams = [markdown.oneByte, markdown.burst, markdown.highRate];
  return Object.freeze({
    acceptedInputBytes:
      streams.reduce((total, stream) => total + stream.acceptedBytes, 0) +
      markdown.sourceAcceptedBytes,
    inputBytes:
      streams.reduce((total, stream) => total + stream.inputBytes, 0) + markdown.sourceInputBytes,
    inputChunks:
      markdown.oneByteChunks.length +
      markdown.burstChunks.length +
      markdown.highRateChunks.length +
      markdown.sourceChunks.length,
    parsedCharacters:
      streams.reduce((total, stream) => total + stream.parsedCharacters, 0) +
      markdown.sourceParsedCharacters,
    parsedChunks:
      streams.reduce((total, stream) => total + stream.parsedChunks, 0) +
      markdown.sourceParsedChunks,
    renderedRevisions:
      streams.reduce((total, stream) => total + stream.renderedRevisions, 0) +
      markdown.sourceRenderedRevisions,
    renderPasses:
      streams.reduce((total, stream) => total + stream.passes, 0) + markdown.sourcePasses,
    revisions:
      streams.reduce((total, stream) => total + stream.revisions, 0) + markdown.sourceRevisions,
    revisionSamples: markdown.oneByte.passes,
    surfaceRevisions:
      streams.reduce((total, stream) => total + stream.surfaceRevisions, 0) +
      markdown.sourceSurfaceRevisions,
  });
}

function contentCorrectness(
  markdown: MarkdownBenchmarkExecution,
  transcript: TranscriptBenchmarkExecution,
  metrics: ContentBenchmarkMetrics,
): JsonValue {
  return {
    idleCalls: metrics.idleCalls,
    input: {
      acceptedHighRateBytes: markdown.highRate.acceptedBytes,
      acceptedInputBytes: metrics.acceptedInputBytes,
      burstChunks: markdown.burstChunks.length,
      highRateChunks: markdown.highRateChunks.length,
      highRateInputBytes: markdown.highRate.inputBytes,
      inputBytes: metrics.inputBytes,
      oneByteChunks: markdown.oneByteChunks.length,
      sourceRevisionChunks: markdown.sourceChunks.length,
    },
    markdown: {
      burstEqualsSource:
        markdown.burst.value.cellFrame.frameHash === markdown.source.cellFrame.frameHash,
      burstFrameHash: markdown.burst.value.cellFrame.frameHash,
      highRateFrameHash: markdown.highRate.value.cellFrame.frameHash,
      highRateParsedCharacters: markdown.highRate.parsedCharacters,
      highRateParsedChunks: markdown.highRate.parsedChunks,
      highRateRevisions: markdown.highRate.revisions,
      highRateSurfaceRevisions: markdown.highRate.surfaceRevisions,
      markdownRenderedRevisions: metrics.markdownRenderedRevisions,
      markdownSurfaceRevisions: metrics.markdownSurfaceRevisions,
      oneByteEqualsBurst:
        markdown.oneByte.value.cellFrame.frameHash === markdown.burst.value.cellFrame.frameHash,
      oneByteEqualsSource:
        markdown.oneByte.value.cellFrame.frameHash === markdown.source.cellFrame.frameHash,
      oneByteFrameHash: markdown.oneByte.value.cellFrame.frameHash,
      oneByteParsedCharacters: markdown.oneByte.parsedCharacters,
      oneByteParsedChunks: markdown.oneByte.parsedChunks,
      oneByteRevisions: markdown.oneByte.revisions,
      oneByteSurfaceRevisions: markdown.oneByte.surfaceRevisions,
      revisionSamples: markdown.oneByte.passes,
      sourceFrameHash: markdown.source.cellFrame.frameHash,
      sourceParsedCharacters: markdown.sourceParsedCharacters,
      sourceParsedChunks: markdown.sourceParsedChunks,
      sourceRevisions: markdown.sourceRevisions,
      sourceSurfaceRevisions: markdown.sourceSurfaceRevisions,
    },
    queuePeak: metrics.queuePeak,
    transcript: {
      bytes: transcript.bytes,
      frameHash: transcript.value.cellFrame.frameHash,
      logicalEntries: transcript.logicalEntries,
      materializedEntries: transcript.materializedEntries,
      controllerMaterializedEntries: transcript.controllerMaterializedEntries,
      changedRevisions: transcript.changedRevisions,
      materializationCalls: transcript.materializationCalls,
      revisionCount: transcript.revisions,
      renderedRevisions: transcript.renderedRevisions,
      tailId: String(transcript.entries.at(-1)?.id ?? ""),
    },
  };
}

function runTranscriptBenchmark(
  nowMicros: () => number,
  phases: Record<SceneRenderStage, number>,
): TranscriptBenchmarkExecution {
  const controller = new BenchmarkTranscriptController({
    maxEntries: CONTENT_BENCHMARK_LOGICAL_ENTRIES,
  });
  const entries = transcriptEntries();
  const transcriptRevisionSize = Math.ceil(entries.length / CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS);
  let value: RenderedElement | undefined;
  let passes = 0;
  let renderedRevisions = 0;
  let changedRevisions = 0;
  let previousFrameHash: string | undefined;

  const renderRevision = (): void => {
    const previousMaterializationCalls = controller.materializationCalls;
    const element = Transcript({
      controller,
      label: "stream transcript",
      maxMaterialized: CONTENT_BENCHMARK_MATERIALIZED_ENTRIES,
    });
    const window = controller.lastMaterializedWindow;
    if (
      window === undefined ||
      controller.materializationCalls !== previousMaterializationCalls + 1
    ) {
      throw new ContentBenchmarkFailure(
        "Transcript surface did not materialize through its public controller path",
      );
    }
    if (window.entries.length > CONTENT_BENCHMARK_MATERIALIZED_ENTRIES) {
      throw new ContentBenchmarkFailure("transcript controller materialized an oversized window");
    }
    if (transcriptElementEntryCount(element) !== window.entries.length) {
      throw new ContentBenchmarkFailure(
        "Transcript surface materialization disagreed with its public controller window",
      );
    }
    value = renderMarkdown(element, nowMicros, phases);
    passes += 1;
    renderedRevisions += 1;
    const frameHash = value.cellFrame.frameHash;
    if (previousFrameHash !== undefined && previousFrameHash !== frameHash) {
      changedRevisions += 1;
    }
    previousFrameHash = frameHash;
  };

  for (
    let offset = 0, revision = 0;
    offset < entries.length;
    offset += transcriptRevisionSize, revision += 1
  ) {
    const batch = entries.slice(offset, offset + transcriptRevisionSize);
    const appendStarted = nowMicros();
    const appended = controller.append(batch);
    phases.admission += elapsedMicros(nowMicros, appendStarted);
    if (!appended.ok) {
      throw new ContentBenchmarkFailure(`transcript append returned ${appended.error.code}`);
    }
    renderRevision();

    const firstVisible = controller.snapshot.entries.at(-CONTENT_BENCHMARK_MATERIALIZED_ENTRIES);
    if (firstVisible === undefined) {
      throw new ContentBenchmarkFailure("transcript append had no visible window");
    }
    const updated = controller.update(firstVisible.id, {
      content: transcriptRevisionContent(firstVisible, revision),
    });
    if (!updated.ok) {
      throw new ContentBenchmarkFailure(`transcript update returned ${updated.error.code}`);
    }
    renderRevision();
  }
  if (value === undefined) throw new ContentBenchmarkFailure("transcript had no revisions");
  const snapshot = controller.snapshot;
  if (snapshot.entries.length !== entries.length) {
    throw new ContentBenchmarkFailure("transcript append path did not retain every logical entry");
  }
  if (changedRevisions < CONTENT_BENCHMARK_TRANSCRIPT_REVISIONS) {
    throw new ContentBenchmarkFailure(
      "Transcript keyed updates did not change their rendered public frame",
    );
  }
  return Object.freeze({
    bytes: snapshot.bytes,
    changedRevisions,
    controllerMaterializedEntries: controller.maxMaterializedEntries,
    entries,
    logicalEntries: snapshot.entries.length,
    materializationCalls: controller.materializationCalls,
    materializedEntries: controller.lastMaterializedWindow?.entries.length ?? 0,
    passes,
    renderedRevisions,
    revisions: Number(snapshot.revision),
    value,
  });
}

function transcriptRevisionContent(entry: TranscriptEntry, revision: number): string {
  const marker = ` revision ${String(revision).padStart(2, "0")}`;
  if (entry.content.length <= marker.length) return marker.slice(0, entry.content.length);
  return `${entry.content.slice(0, entry.content.length - marker.length)}${marker}`;
}

interface MarkdownStreamExecution {
  readonly acceptedBytes: number;
  readonly inputBytes: number;
  readonly parsedCharacters: number;
  readonly parsedChunks: number;
  readonly renderedRevisions: number;
  readonly passes: number;
  readonly revisions: number;
  readonly surfaceRevisions: number;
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
  // Keep array identity stable so the public chunk surface consumes only new input.
  const retainedChunks: string[] = [];
  const sampledRevisions = sampleRevisionIndexes(chunks.length);
  let acceptedBytes = 0;
  let inputBytes = 0;
  let value: RenderedElement | undefined;
  let surfaceRevisions = 0;
  let renderedRevisions = 0;
  let passes = 0;
  let acceptedChunkCount = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (chunk === undefined) continue;
    inputBytes += utf8ByteLength(chunk);
    const previousParsedCharacters = controller.snapshot.metrics.parsedCharacters;
    retainedChunks.push(chunk);
    const element = Markdown({ controller, chunks: retainedChunks, label, streaming });
    const snapshot = controller.snapshot;
    if (snapshot.metrics.resets !== 0) {
      throw new ContentBenchmarkFailure(`${label} append path unexpectedly reset`);
    }
    const acceptedCharacters = snapshot.metrics.parsedCharacters - previousParsedCharacters;
    acceptedBytes += utf8ByteLength(chunk.slice(0, acceptedCharacters));
    if (acceptedCharacters > 0) acceptedChunkCount = index + 1;
    surfaceRevisions += 1;
    if (sampledRevisions.has(index)) {
      value = renderMarkdown(element, nowMicros, phases);
      renderedRevisions += 1;
      passes += 1;
    }
  }
  const stableSnapshot = controller.snapshot;
  for (let repeat = 0; repeat < 32; repeat += 1) {
    Markdown({ controller, chunks: retainedChunks, label, streaming });
    if (controller.snapshot !== stableSnapshot) {
      throw new ContentBenchmarkFailure(`${label} repeated chunk revision changed its snapshot`);
    }
  }
  // A truncated stream only retains its accepted prefix. Replaying discarded
  // suffix chunks would measure input rejection again rather than a bounded
  // equivalent surface revision.
  const recreatedChunks = stableSnapshot.truncated
    ? retainedChunks.slice(0, acceptedChunkCount)
    : [...retainedChunks];
  for (let repeat = 0; repeat < 4; repeat += 1) {
    Markdown({ controller, chunks: [...recreatedChunks], label, streaming });
    if (controller.snapshot !== stableSnapshot) {
      throw new ContentBenchmarkFailure(`${label} equivalent chunk revision changed its snapshot`);
    }
  }
  if (value === undefined) throw new ContentBenchmarkFailure(`${label} stream had no chunks`);
  const snapshot = controller.snapshot;
  return Object.freeze({
    acceptedBytes,
    inputBytes,
    parsedCharacters: snapshot.metrics.parsedCharacters,
    parsedChunks: snapshot.metrics.parsedChunks,
    renderedRevisions,
    passes,
    revisions: snapshot.revision,
    surfaceRevisions,
    source: snapshot.source,
    value,
  });
}

function renderMarkdownSourceRevisions(
  chunks: readonly string[],
  completeSource: string,
  label: string,
  nowMicros: () => number,
  phases: Record<SceneRenderStage, number>,
): MarkdownStreamExecution {
  const controller = new MarkdownController();
  const sampledRevisions = sampleRevisionIndexes(chunks.length);
  let acceptedBytes = 0;
  let inputBytes = 0;
  let sourceLength = 0;
  let value: RenderedElement | undefined;
  let surfaceRevisions = 0;
  let renderedRevisions = 0;
  let passes = 0;
  for (let index = 0; index < chunks.length; index += 1) {
    const chunk = chunks[index];
    if (chunk === undefined) continue;
    inputBytes += utf8ByteLength(chunk);
    const previousParsedCharacters = controller.snapshot.metrics.parsedCharacters;
    sourceLength += chunk.length;
    const source = completeSource.slice(0, sourceLength);
    const element = Markdown({ controller, source, label, streaming: true });
    const snapshot = controller.snapshot;
    if (snapshot.metrics.resets !== 0) {
      throw new ContentBenchmarkFailure(`${label} source path unexpectedly reset`);
    }
    surfaceRevisions += 1;
    const acceptedCharacters = snapshot.metrics.parsedCharacters - previousParsedCharacters;
    acceptedBytes += utf8ByteLength(chunk.slice(0, acceptedCharacters));
    if (sampledRevisions.has(index)) {
      value = renderMarkdown(element, nowMicros, phases);
      renderedRevisions += 1;
      passes += 1;
    }
  }
  if (value === undefined) throw new ContentBenchmarkFailure(`${label} source had no revisions`);
  const snapshot = controller.snapshot;
  return Object.freeze({
    acceptedBytes,
    inputBytes,
    parsedCharacters: snapshot.metrics.parsedCharacters,
    parsedChunks: snapshot.metrics.parsedChunks,
    renderedRevisions,
    passes,
    revisions: snapshot.revision,
    surfaceRevisions,
    source: snapshot.source,
    value,
  });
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

function utf8ByteLength(value: string): number {
  return TEXT_ENCODER.encode(value).byteLength;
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
  const pending: string[] = [];
  let pendingLength = 0;
  let remaining = totalBytes;
  let index = 0;
  while (remaining > 0) {
    const block = highRateMarkdownBlock(index);
    index += 1;
    let offset = 0;
    while (offset < block.length && remaining > 0) {
      const available = Math.min(
        block.length - offset,
        remaining,
        HIGH_RATE_BURST_SIZE - pendingLength,
      );
      pending.push(block.slice(offset, offset + available));
      pendingLength += available;
      offset += available;
      remaining -= available;
      if (pendingLength === HIGH_RATE_BURST_SIZE || remaining === 0) {
        chunks.push(pending.join(""));
        pending.length = 0;
        pendingLength = 0;
      }
    }
  }
  return Object.freeze(chunks);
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
